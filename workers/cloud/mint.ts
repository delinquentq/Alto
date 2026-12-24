// Mint (AUI-844): your own app store, a deployments cloud for Alto apps. workers/cloud/mint-core.ts has the rules; this is
// the Durable Object that keeps them, one per store, plus one, "dir", that knows whose store is whose.
//
// A store (v1: one per account, its owner's; teams later, as members of the store) holds its apps. Each app has:
//   - its signing key: P-384, made here on the app's first deploy and kept in this object's SQLite, like the
//     platform's own key (KeyStore). Legacy Ed25519 apps rotate to P-384 on next deploy and dual-list both keys in
//     their DID document. No route returns a private key and nothing logs it.
//   - its deployments: every build Mint signed for it, each kept by the cloud's AppStore (verified like any upload)
//     and public by hash, so each has a link that opens it in Alto. A full AppStore prunes old builds, never
//     production's (mintBundlesInUse).
//   - production: the deployment its feed lists, and every promotion before it (rollback is promoting an older one).
//   - whether the store offers it: unlist and relist (mint-core.ts).
//
// It also holds keys it didn't make (AUI-854): an existing app's own signing key (did:web:…:apps:calendar), added by
// whoever holds it, or made here for it, so Mint signs that app's .wbn as it is, with no restamp (mintSign). One object per
// DID ("k:<did>"), with one key per account in it: an app two accounts release has two, both in its DID document. Each is
// sealed with the cloud's at-rest secret (ai-keys.ts); only its owner and the accounts they share it with sign with it.
//
// Reached from three doors, all in workers/cloud/worker.ts: a CLI on its device login (/api/cloud/cli/mint/…), the Mint app's
// LiveWorker (env.alto.host.call("mint", …), only for the Mint app), and the public files (/mint/<store>/…: DID
// documents, feeds, the store's catalog), which the dashboard worker passes on.
import { appStore, movedTo, storageDid } from "./did-alias";
import { DurableObject, type DurableObjectState } from "cloudflare:workers";
import { FormatError, parseAppHead, signatures, signBundle, webCryptoSigner, innerBundle } from "../dashboard/src/lib/swbn/integrity";
import { resignedLayout } from "../dashboard/src/lib/swbn/sections";
import { bootManifestInfo } from "../dashboard/src/lib/swbn/boot-manifest";
import { HEAD_READ, MAX_HEAD } from "../dashboard/src/lib/swbn/range";
import { bundleObject, bundleUrl } from "../dashboard/src/lib/bundle-url";
import {
  catalogUrl,
  checkSlug,
  checkClaimable,
  DEPLOYMENT_ID,
  didDocument,
  MAX_DEPLOY_BYTES,
  MAX_NOTE,
  MintError,
  mintUrls,
  newDeploymentId,
  openLink,
  promotionKind,
  restamp,
  type Deployment,
  type Promotion,
} from "./mint-core";
import { readMintDid } from "./mint-did";
import { aiKeysSecret, keysKey, openKey, sealKey } from "./ai-keys";
import { BUNDLE_PART_BYTES, MAX_PARTS_BUNDLE_BYTES, signedByDid, verifyDeployRange } from "./deploy";
import { hex } from "../dashboard/src/lib/swbn/digest";
import { didFetcher, type R2BucketLike } from "./worker";
import { verifyBundle } from "../dashboard/src/lib/swbn/verify";
import { readManifest } from "../dashboard/src/lib/swbn/manifest";
import { bundleMcpListingError } from "../dashboard/src/lib/swbn/mcp-listing";
import { partsProof } from "../dashboard/src/lib/swbn/parts";
import { compressP384, formatKey, fromBase64, parseJwk, toBase64Url, toMultikey, type PublicKey } from "../dashboard/src/lib/swbn/keys";
import { allowedKeys, movedFromDidDocument, moveStatement, parseDid, readDidDocument, signMoveOp, type MoveOp } from "../dashboard/src/lib/swbn/identity";
import { cleanHandle } from "../dashboard/src/lib/handles";
import { readPayload, SecretsError } from "./secrets";

interface MintEnv {
  /** Alto's shell origins (worker.ts Env): the first is where Mint's public files live, the host its DIDs name, and the page its links open. */
  ALTO_SHELL_ORIGINS: string;
  /** The bucket the cloud's builds are served from (workers/dashboard/src/lib/bundle-url.ts). */
  BUNDLES: { get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>; head(key: string): Promise<unknown | null> };
  /** Where a build Mint signs in parts waits while it is checked and signed (mintSignParts), then is deleted. */
  BLOBS?: R2BucketLike;
  /** The cloud's at-rest secret (ai-keys.ts): seals the keys Mint holds for apps it didn't make. */
  ALTO_AI_KEYS_SECRET?: string;
  APPOS_AI_KEYS_SECRET?: string;
}

/** The AppStore's side, as Mint uses it (workers/cloud/worker.ts). */
interface AppStoreStub {
  put(bytes: Uint8Array, did: string, options?: { frontendOnly?: boolean }): Promise<{ bundleHash: string; version: string; build?: number }>;
}

/** An app as Mint lists it. */
export interface MintApp {
  slug: string;
  name: string;
  description?: string;
  did: string;
  feed: string;
  created: number;
  production: (Deployment & { promoted: number; links: Links }) | null;
  deployments: number;
  /** When it was unlisted (unlist): off the store's catalog, its feed empty. None while it is listed. */
  unlisted?: number;
}

export interface Links {
  /** The signed build, public by hash. */
  bundle: string;
  /** Opens this build in Alto. */
  open: string;
}

const storeName = (slug: string) => `s:${slug}`;

interface AppRow {
  slug: string;
  name: string;
  description: string | null;
  created: number;
  next_build: number;
  unlisted: number | null;
}

/**
 * Errors cross Durable Object RPC as their message only, so the store's methods answer a refusal as { refused } and
 * the callers here throw it again as a MintError, with its code and status.
 */
type Answer<T> = { ok: T } | { refused: { code: string; message: string; status: number } };

async function answer<T>(work: () => T | Promise<T>): Promise<Answer<T>> {
  try {
    return { ok: await work() };
  } catch (e) {
    if (e instanceof MintError) return { refused: { code: e.code, message: e.message, status: e.status } };
    throw e;
  }
}

async function unwrap<T>(a: Promise<Answer<T>>): Promise<T> {
  const r = await a;
  if ("refused" in r) throw new MintError(r.refused.code, r.refused.message, r.refused.status);
  return r.ok;
}

/** Mint's origin: its public files, its DIDs' host and the page its links open. */
export function mintOrigin(env: MintEnv): string {
  return new URL(env.ALTO_SHELL_ORIGINS.split(/\s+/).filter(Boolean)[0]!).origin;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Infers PublicKey from stored raw bytes: 49-byte compressed SEC1 P-384, or 32-byte legacy Ed25519. */
function storedPublicKey(raw: Uint8Array): PublicKey {
  return raw.length === 49 ? { type: "p384", raw } : { type: "ed25519", raw };
}

/** Generates a new P-384 signing keypair (PKCS#8 private + 49-byte compressed SEC1 public). */
async function generateP384Key(): Promise<{ pkcs8: Uint8Array; raw: Uint8Array }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  const raw = compressP384(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer));
  return { pkcs8, raw };
}

/** Imports a stored PKCS#8 private key matching `raw` (49B P-384 or 32B Ed25519). */
function importMintPrivateKey(pkcs8: Uint8Array | ArrayBuffer, raw: Uint8Array): Promise<CryptoKey> {
  const algo = raw.length === 49 ? ({ name: "ECDSA", namedCurve: "P-384" } as const) : ({ name: "Ed25519" } as const);
  return crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, algo, false, ["sign"]);
}

/** Signs `data` with an imported P-384 or Ed25519 private key. */
async function signWithMintKey(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  const algo = key.algorithm.name === "ECDSA" ? ({ name: "ECDSA", hash: "SHA-384" } as const) : ({ name: "Ed25519" } as const);
  return new Uint8Array(await crypto.subtle.sign(algo, key, data as BufferSource));
}

/**
 * One call for `user`: finds their store in "dir" (create-store makes it) and runs `op` there. What the CLI and the
 * Mint app's host call share.
 */
export async function mintCall(exports: any, user: string, op: unknown, input: unknown): Promise<unknown> {
  const dir = exports.MintStore.getByName("dir");
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof op === "string" && op.startsWith("key-")) return heldCall(exports, user, op, i);
  if (op === "create-store") {
    const slug = checkSlug("store", i.store);
    await unwrap(dir.claim(user, slug));
    await unwrap(exports.MintStore.getByName(storeName(slug)).init(slug, user));
    return { store: await unwrap(exports.MintStore.getByName(storeName(slug)).call(user, "store", {})) };
  }
  const slug: string | null = await dir.storeOf(user);
  if (op === "store") return { store: slug ? await unwrap(exports.MintStore.getByName(storeName(slug)).call(user, "store", {})) : null };
  if (!slug) throw new MintError("no-store", "You have no store yet. Make one first: mint store <name>, or open Mint.", 404);
  return unwrap(exports.MintStore.getByName(storeName(slug)).call(user, String(op), input));
}

/** A deploy for `user` into their store (made on the first deploy, named `store`, when they have none). */
export async function mintDeploy(exports: any, user: string, input: { app: string; bytes: Uint8Array; note?: string; store?: string }): Promise<unknown> {
  const dir = exports.MintStore.getByName("dir");
  let slug: string | null = await dir.storeOf(user);
  if (!slug) {
    if (!input.store) throw new MintError("no-store", "You have no store yet. Name it: mint deploy --store <name>, or make it in Mint.", 404);
    slug = checkSlug("store", input.store);
    await unwrap(dir.claim(user, slug));
    await unwrap(exports.MintStore.getByName(storeName(slug)).init(slug, user));
  }
  return unwrap(exports.MintStore.getByName(storeName(slug)).deploy(user, input.app, input.bytes, input.note));
}

// --- Keys Mint holds for apps it didn't make (AUI-854)

/** A held key, in its DID's object: the private half sealed (ai-keys.ts), bound to the DID. */
interface Held {
  did: string;
  owner: string;
  /** Accounts the owner shared it with: they sign, they don't manage. */
  members: string[];
  sealed: { iv: string; ct: string };
  /** The public half, raw, base64url. */
  publicRaw: string;
  created: number;
}

const heldName = (did: string) => `k:${did}`;
/** The sealed key's associated data: it opens only as this DID's. */
const heldSeal = (did: string) => `mint-key:${did}`;
/** What a key signs on key-add, to show Mint the DID's document lists it. */
// The challenges keep "appos" from before the Alto rename: keys sign them.
const addChallenge = (did: string, at: number) => `appos-mint-key:${did}:${at}`;
const notHeld = (did: string) => new MintError("not-held", `Mint holds no key for ${did} you may sign with.`, 404);

/** How long a signing upload in parts stays open. */
const SIGN_PARTS_MS = 60 * 60 * 1000;

function heldDid(v: unknown): string {
  const did = typeof v === "string" ? parseDid(v) : undefined;
  if (!did) throw new MintError("bad-did", `Name the app by its DID (did:web:…), not ${JSON.stringify(v)}.`);
  return did.id;
}

/**
 * key-add { did, key } (PKCS#8, base64url), key-carry { from, did } (the old DID's key, for the DID it moves to),
 * key-sign-move { did, to } (the old DID's move proof), key-create { did } (a key Mint makes, for the DID's
 * document to list), key-remove { did }, key-share / key-unshare { did, member: "@handle" }. */
async function heldCall(exports: any, user: string, op: string, i: Record<string, unknown>): Promise<unknown> {
  const did = heldDid(i.did);
  const held = exports.MintStore.getByName(heldName(did));
  switch (op) {
    case "key-add": {
      let pkcs8: Uint8Array;
      try {
        pkcs8 = fromBase64(String(i.key ?? ""));
      } catch {
        throw new MintError("bad-key", "Send the private key as PKCS#8, base64url.");
      }
      return unwrap(held.heldAdd(user, did, pkcs8));
    }
    case "key-create":
      return unwrap(held.heldCreate(user, did));
    case "key-carry": {
      // The key Mint holds for the app's old DID, held for its new one too (AUI-1063): its owner asks, and the new
      // DID's document names the old one as moved from and lists the key (heldAdd checks that).
      const from = heldDid(i.from);
      const { key } = (await unwrap(exports.MintStore.getByName(heldName(from)).heldCarry(user, from, did))) as { key: string };
      return unwrap(held.heldAdd(user, did, fromBase64(key)));
    }
    case "key-sign-move":
      // The old DID's proof for its move (identity.ts moveStatement), signed with the key Mint holds for it.
      return unwrap(held.heldSignMove(user, did, heldDid(i.to)));
    case "key-remove":
      return unwrap(held.heldRemove(user, did));
    case "key-share":
    case "key-unshare": {
      let handle: string;
      try {
        handle = cleanHandle(i.member);
      } catch {
        throw new MintError("no-person", `Name the person by their handle (@name), not ${JSON.stringify(i.member)}.`, 400);
      }
      const member: string | null = await exports.Directory.getByName("all").userOf(handle);
      if (!member) throw new MintError("no-person", `No one has the handle @${handle}.`, 404);
      return unwrap(held.heldShare(user, did, member, op === "key-share"));
    }
    default:
      throw new MintError("bad-op", `Mint has no ${JSON.stringify(op)}.`, 400);
  }
}

/** What mintSign answers: the signed bundle, its hash, and the App Store upload's proof for it (5 minutes). */
export interface Signed {
  bundle: Uint8Array;
  did: string;
  hash: string;
  /** at=&sig=: partsProof(did, size, hash, at) signed with the app's key, what POST /api/cloud/store/<did> takes. */
  proof: string;
}

/** Signs `bytes` (a .wbn, signed or not) as the app its manifest names, with the key Mint holds for it. */
export async function mintSign(exports: any, user: string, bytes: Uint8Array): Promise<Signed> {
  if (bytes.length > MAX_DEPLOY_BYTES) throw new MintError("too-big", `A build is capped at ${MAX_DEPLOY_BYTES >> 20} MB.`, 413);
  const wbn = innerBundle(bytes);
  let did: string | undefined;
  try {
    did = readManifest(wbn).did;
  } catch {
    throw new MintError("not-a-bundle", "That isn't a Web Bundle (.wbn).");
  }
  if (!did) throw new MintError("no-did", "The bundle's manifest names no app (alto.did): Mint signs as the app its manifest names.");
  if (!parseDid(did)) throw new MintError("bad-did", `The manifest's alto.did isn't a DID: ${JSON.stringify(did)}.`);
  const listing = bundleMcpListingError(wbn);
  if (listing) throw new MintError("bad-listing", listing);
  return unwrap(exports.MintStore.getByName(heldName(did)).heldSign(user, did, wbn));
}

/**
 * A build over MAX_DEPLOY_BYTES, signed in parts and never held whole (AUI-854). The author's machine sends the size of
 * its unsigned Alto bundle ("begin", packed with its manifest naming the app), then the bundle in parts of partBytes
 * ("part"), then the parts' etags ("end"). Mint puts the parts together in R2, reads their head, signs its build hash,
 * checks the signed build by range reads as the App Store checks a build sent in parts (verifyDeployRange: every file
 * against its hash, against the live DID document), deletes the staged build and answers the signature: the author's
 * machine puts it in its bundle (sections.ts withSignatures), the same bytes Mint checked.
 */
export type SignParts =
  | { step: "begin"; size: number }
  | { step: "part"; id: string; part: number; bytes: Uint8Array }
  | { step: "end"; id: string; etags: string[] };

export interface SignedParts {
  did: string;
  /** The signature section's pair: the key's multikey and its signature, base64url. */
  signature: [string, string];
  /** The build hash, hex. */
  hash: string;
  proof: string;
}

export async function mintSignParts(exports: any, user: string, did: unknown, step: SignParts): Promise<unknown> {
  const id = heldDid(did);
  return unwrap(exports.MintStore.getByName(heldName(id)).heldParts(user, id, step));
}

/**
 * Signs a server secrets upload's payload (secrets.ts) with the key Mint holds for its app, for whoever may sign its
 * builds: `alto secrets` without --key. Only a fresh payload for that DID (secrets.ts readPayload): the key signs
 * nothing else this way, and Mint sees the values' digest, never a value. It answers only a signature the
 * DID document lists the key for now.
 */
export async function mintSignSecrets(exports: any, user: string, payload: Uint8Array): Promise<{ did: string; sig: string }> {
  let did: unknown;
  try {
    did = JSON.parse(new TextDecoder().decode(payload))?.did;
  } catch {
    did = undefined;
  }
  const id = heldDid(did);
  return unwrap(exports.MintStore.getByName(heldName(id)).heldSignSecrets(user, id, payload));
}

/** A public file (/mint/<store>/…): a DID document, a feed or the catalog, as JSON; null for none. */
export async function mintPublic(exports: any, store: string, app: string | undefined, file: string): Promise<unknown | null> {
  return exports.MintStore.getByName(storeName(store)).publicFile(app ?? null, file);
}

/**
 * The builds of `did` Mint needs the cloud to keep: its app's production, which the feed and the catalog link by hash.
 * None for a DID that isn't a Mint app here. The app's AppStore spares them when it prunes (AppStore.#makeRoom).
 */
export async function mintBundlesInUse(exports: any, env: MintEnv, did: string): Promise<string[]> {
  const mint = readMintDid(did, new URL(mintOrigin(env)).host);
  return mint ? exports.MintStore.getByName(storeName(mint.store)).bundlesInUse(mint.app) : [];
}

export class MintStore extends DurableObject<MintEnv> {
  constructor(ctx: DurableObjectState, env: MintEnv) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    // "dir": who owns which store.
    sql.exec(`CREATE TABLE IF NOT EXISTS stores (slug TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, created INTEGER NOT NULL)`);
    // A store's own.
    sql.exec(`CREATE TABLE IF NOT EXISTS apps (slug TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, created INTEGER NOT NULL, next_build INTEGER NOT NULL)`);
    // When the app was unlisted; null while it is listed. Apps from before are listed.
    if (!sql.exec(`SELECT 1 FROM pragma_table_info('apps') WHERE name = 'unlisted'`).toArray().length) sql.exec(`ALTER TABLE apps ADD COLUMN unlisted INTEGER`);
    sql.exec(`CREATE TABLE IF NOT EXISTS keys (app TEXT PRIMARY KEY, private_pkcs8 BLOB NOT NULL, public_raw BLOB NOT NULL, created INTEGER NOT NULL)`);
    // P-384 rotation columns for apps originally created with an Ed25519 key (dual-listed in did.json so older builds keep verifying).
    const keyCols = new Set(sql.exec(`SELECT name FROM pragma_table_info('keys')`).toArray().map((r) => r.name));
    if (!keyCols.has("p384_pkcs8")) sql.exec(`ALTER TABLE keys ADD COLUMN p384_pkcs8 BLOB`);
    if (!keyCols.has("p384_raw")) sql.exec(`ALTER TABLE keys ADD COLUMN p384_raw BLOB`);
    sql.exec(
      `CREATE TABLE IF NOT EXISTS deployments (id TEXT PRIMARY KEY, app TEXT NOT NULL, build INTEGER NOT NULL, version TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL, by TEXT NOT NULL, note TEXT, rollback_of TEXT)`,
    );
    sql.exec(`CREATE INDEX IF NOT EXISTS deployments_app ON deployments (app, build)`);
    // Each build's own name and description, for the catalog to list production's; deployments from before have none.
    const columns = new Set(sql.exec(`SELECT name FROM pragma_table_info('deployments')`).toArray().map((r) => r.name));
    if (!columns.has("name")) sql.exec(`ALTER TABLE deployments ADD COLUMN name TEXT`);
    if (!columns.has("description")) sql.exec(`ALTER TABLE deployments ADD COLUMN description TEXT`);
    sql.exec(`CREATE TABLE IF NOT EXISTS promotions (app TEXT NOT NULL, deployment TEXT NOT NULL, build INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS promotions_app ON promotions (app, at)`);
  }

  // --- "dir"

  storeOf(user: string): string | null {
    const row = this.ctx.storage.sql.exec(`SELECT slug FROM stores WHERE owner = ?`, user).toArray()[0];
    return row ? (row.slug as string) : null;
  }

  /** Gives `user` the store `slug`: one each (v1), and a name nobody has. Their own again is fine. */
  claim(user: string, slug: string): Promise<Answer<void>> {
    return answer(() => this.#claim(user, slug));
  }

  #claim(user: string, slug: string): void {
    const sql = this.ctx.storage.sql;
    const mine = this.storeOf(user);
    if (mine === slug) return;
    if (mine) throw new MintError("has-store", `You have a store already: ${mine}. One each, for now.`, 409);
    checkClaimable(slug);
    if (sql.exec(`SELECT 1 FROM stores WHERE slug = ?`, slug).toArray().length) throw new MintError("taken", `The store name ${slug} is taken.`, 409);
    sql.exec(`INSERT INTO stores (slug, owner, created) VALUES (?, ?, ?)`, slug, user, Date.now());
  }

  // --- a store

  init(slug: string, owner: string): Promise<Answer<void>> {
    return answer(() => this.#init(slug, owner));
  }

  #init(slug: string, owner: string): void {
    const kv = this.ctx.storage.kv;
    const had = kv.get<{ slug: string; owner: string }>("store");
    if (had && (had.slug !== slug || had.owner !== owner)) throw new MintError("taken", `The store name ${slug} is taken.`, 409);
    if (!had) kv.put("store", { slug, owner, created: Date.now() });
  }

  #store(user?: string): { slug: string; owner: string; created: number } {
    const s = this.ctx.storage.kv.get<{ slug: string; owner: string; created: number }>("store");
    if (!s) throw new MintError("no-store", "No such store.", 404);
    // v1: the owner only. Teams: the store's members, with roles, here.
    if (user !== undefined && s.owner !== user) throw new MintError("forbidden", "This store isn't yours.", 403);
    return s;
  }

  call(user: string, op: string, input: unknown): Promise<Answer<unknown>> {
    return answer(() => this.#call(user, op, input));
  }

  async #call(user: string, op: string, input: unknown): Promise<unknown> {
    const store = this.#store(user);
    const i = (input ?? {}) as Record<string, unknown>;
    switch (op) {
      case "store":
        return { slug: store.slug, created: store.created, catalog: catalogUrl(mintOrigin(this.env), store.slug) };
      case "apps":
        return { apps: this.#apps() };
      case "app": {
        const app = this.#app(checkSlug("app", i.app));
        return { app: this.#listed(app), deployments: this.#deployments(app.slug).map((d) => ({ ...d, links: this.#links(app.slug, d.hash) })), promotions: this.#promotions(app.slug) };
      }
      case "promote":
        return this.#promote(user, checkSlug("app", i.app), str(i.deployment) ?? "");
      case "rollback": {
        const app = checkSlug("app", i.app);
        const history = this.#promotions(app);
        // The build production listed before the current one; a rollback's own contents are its original's.
        const current = history[0]?.deployment;
        const before = history.find((p) => p.deployment !== current);
        if (!before) throw new MintError("nothing-before", "Production has had no other build to go back to.", 409);
        const target = this.#deployment(before.deployment)!;
        return this.#promote(user, app, target.id);
      }
      case "unlist":
      case "relist":
        return this.#list(checkSlug("app", i.app), op === "relist");
      default:
        throw new MintError("bad-op", `Mint has no ${JSON.stringify(op)}.`, 400);
    }
  }

  /** Restamps the author's bundle as the app's next build, signs it with the app's key and stores it. */
  deploy(user: string, appSlug: unknown, bytes: Uint8Array, note?: unknown): Promise<Answer<unknown>> {
    return answer(() => this.#deploy(user, appSlug, bytes, note));
  }

  async #deploy(user: string, appSlug: unknown, bytes: Uint8Array, note?: unknown): Promise<unknown> {
    const store = this.#store(user);
    const slug = checkSlug("app", appSlug);
    const text = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, MAX_NOTE) : "";
    const origin = mintOrigin(this.env);
    const urls = mintUrls(origin, store.slug, slug);
    const sql = this.ctx.storage.sql;
    // The build number is taken before anything awaits, so two deploys at once never share one.
    const now = Date.now();
    const known = this.#appRow(slug);
    const build = known ? known.next_build : 1;
    const stamped = restamp(innerBundle(bytes), { did: urls.did, build, feed: urls.feed });
    if (known) sql.exec(`UPDATE apps SET next_build = ? WHERE slug = ?`, build + 1, slug);
    else sql.exec(`INSERT INTO apps (slug, name, description, created, next_build) VALUES (?, ?, ?, ?, ?)`, slug, stamped.name, stamped.description ?? null, now, build + 1);
    let hash: string;
    try {
      const signed = await signBundle(stamped.wbn, urls.did, [await this.#signer(slug)]);
      hash = (await this.#keep(urls.did, signed)).bundleHash;
    } catch (e) {
      // A refused first deploy leaves no app behind, unless another deploy took a build number since.
      if (!known) sql.exec(`DELETE FROM apps WHERE slug = ? AND next_build = ?`, slug, build + 1);
      throw e;
    }
    // The name and description are the build's only once the build is kept.
    if (known) sql.exec(`UPDATE apps SET name = ?, description = ? WHERE slug = ?`, stamped.name, stamped.description ?? null, slug);
    const d: Deployment = { id: newDeploymentId(), app: slug, build, version: stamped.version, hash, created: now, by: user, ...(text ? { note: text } : {}) };
    this.#insert(d, stamped);
    console.log(JSON.stringify({ src: "alto-cloud", event: "mint-deployed", store: store.slug, app: slug, build }));
    return { deployment: { ...d, links: this.#links(slug, d.hash) }, did: urls.did, ...(stamped.replacedDid ? { replacedDid: stamped.replacedDid } : {}) };
  }

  /** A public file, as JSON; null for none. */
  async publicFile(app: string | null, file: string): Promise<unknown | null> {
    const s = this.ctx.storage.kv.get<{ slug: string }>("store");
    if (!s) return null;
    const origin = mintOrigin(this.env);
    if (file === "catalog.json") {
      const apps = this.#apps().filter((a) => a.production && !a.unlisted);
      return {
        name: s.slug,
        // Production's own name and description, as the bundle it links says: a newer deploy not yet promoted isn't listed.
        apps: apps.map((a) => ({ a, own: this.#listing(a.production!.id) })).map(({ a, own }) => ({
          id: a.did,
          name: own?.name ?? a.name,
          description: (own ? own.description : a.description) ?? "",
          publisher: s.slug,
          feed: a.feed,
          bundle: a.production!.links.bundle,
        })),
      };
    }
    const row = app ? this.#appRow(app) : undefined;
    if (!row) return null;
    const urls = mintUrls(origin, s.slug, row.slug);
    if (file === "did.json") {
      const key = this.ctx.storage.sql.exec(`SELECT public_raw, p384_raw FROM keys WHERE app = ?`, row.slug).toArray()[0];
      if (!key) return null;
      const primary = storedPublicKey(new Uint8Array(key.public_raw as ArrayBuffer));
      const keys: PublicKey[] = key.p384_raw
        ? [{ type: "p384", raw: new Uint8Array(key.p384_raw as ArrayBuffer) }, primary]
        : [primary];
      return didDocument(urls.did, keys, urls.feed);
    }
    if (file === "updates.json") {
      if (row.unlisted) return { versions: [] };
      const current = this.#promotions(row.slug)[0];
      const d = current && this.#deployment(current.deployment);
      return { versions: d ? [{ version: d.version, build: d.build, src: bundleUrl(urls.did, d.hash), hash: d.hash }] : [] };
    }
    return null;
  }

  /** The hashes of `app`'s builds the cloud must keep (mintBundlesInUse): production's, if it has one. */
  bundlesInUse(app: string): string[] {
    const current = this.#promotions(app)[0];
    const d = current && this.#deployment(current.deployment);
    return d ? [d.hash] : [];
  }

  // --- a held key ("k:<did>")

  heldAdd(user: string, did: string, pkcs8: Uint8Array): Promise<Answer<unknown>> {
    return answer(() => this.#heldAdd(user, did, pkcs8));
  }

  async #heldAdd(user: string, did: string, pkcs8: Uint8Array): Promise<unknown> {
    let key: CryptoKey | undefined;
    for (const algo of [{ name: "ECDSA", namedCurve: "P-384" } as const, { name: "Ed25519" } as const]) {
      try {
        key = await crypto.subtle.importKey("pkcs8", pkcs8 as Uint8Array<ArrayBuffer>, algo, true, ["sign"]);
        break;
      } catch {
        // Try next supported algorithm.
      }
    }
    if (!key) throw new MintError("bad-key", "That isn't a P-384 or Ed25519 private key (PKCS#8).");
    const pub = parseJwk(await crypto.subtle.exportKey("jwk", key));
    if (!pub) throw new MintError("bad-key", "That isn't a P-384 or Ed25519 private key (PKCS#8).");
    const at = Date.now();
    const challenge = addChallenge(did, at);
    const sig = await signWithMintKey(key, new TextEncoder().encode(challenge));
    if (!(await signedByDid(did, challenge, sig, this.#didFetcher()))) {
      throw new MintError("not-listed", `${did}'s DID document doesn't list this key now, or can't be read. Mint holds only a key the app's DID lists.`, 403);
    }
    return this.#hold(user, did, pkcs8, pub.raw, "added");
  }

  /**
   * key-create: Mint makes a key for the app itself, so no private key ever moves, and answers its public half, for the
   * app's DID document to list. Anyone may ask for one of their own: it takes no one else's place, and it signs nothing
   * until the DID's publisher lists it (every signature here is checked against the live document before it goes back).
   */
  heldCreate(user: string, did: string): Promise<Answer<unknown>> {
    return answer(async () => {
      const { pkcs8, raw } = await generateP384Key();
      return { ...(await this.#hold(user, did, pkcs8, raw, "created")), created: true };
    });
  }

  /**
   * Keeps `pkcs8` sealed as the key `user` holds for `did`, never touching another account's. An added key takes the
   * place of their own before it; a created one doesn't, as the document may list that one.
   */
  async #hold(user: string, did: string, pkcs8: Uint8Array, raw: Uint8Array, how: "added" | "created"): Promise<{ did: string; key: string; replaced?: true }> {
    const sealed = await sealKey(await keysKey(aiKeysSecret(this.env)), heldSeal(did), toBase64Url(pkcs8));
    const slot = this.#slot(user);
    const had = this.ctx.storage.kv.get<Held>(slot);
    if (had && how === "created") throw new MintError("has-key", `You hold a key for ${did} here already (${toMultikey(storedPublicKey(fromBase64(had.publicRaw)))}). Remove it first for a new one.`, 409);
    this.ctx.storage.kv.put(slot, { did, owner: user, members: had?.members ?? [], sealed, publicRaw: toBase64Url(raw), created: had?.created ?? Date.now() } satisfies Held);
    console.log(JSON.stringify({ src: "alto-cloud", event: `mint-key-${how}`, did, replaced: !!had }));
    return { did, key: toMultikey(storedPublicKey(raw)), ...(had ? { replaced: true as const } : {}) };
  }

  /**
   * key-carry's first half, in the old DID's object: its owner's key (PKCS#8, base64url) for `to`, when `to`'s live
   * document names this DID in AltoMovedFrom. The new DID's object then adds it as it adds any key (heldAdd).
   */
  heldCarry(user: string, did: string, to: string): Promise<Answer<{ key: string }>> {
    return answer(async () => {
      const h = await this.#movingTo(user, did, to);
      const pkcs8 = await openKey(await keysKey(aiKeysSecret(this.env)), heldSeal(did), h.sealed);
      console.log(JSON.stringify({ src: "alto-cloud", event: "mint-key-carried", did, to }));
      return { key: pkcs8 };
    });
  }

  /**
   * key-sign-move: the proof of `did`'s move to `to` (identity.ts moveStatement), for its key's owner, base64url; and,
   * for a did:key, the same move as an op signed now (identity.ts MoveOp), what a did:key moves by.
   */
  heldSignMove(user: string, did: string, to: string): Promise<Answer<{ did: string; to: string; proof: string; op?: MoveOp }>> {
    return answer(async () => {
      const h = await this.#movingTo(user, did, to);
      const pkcs8 = fromBase64(await openKey(await keysKey(aiKeysSecret(this.env)), heldSeal(did), h.sealed));
      const raw = fromBase64(h.publicRaw);
      const key = await importMintPrivateKey(pkcs8, raw);
      const sig = await signWithMintKey(key, moveStatement(did, to));
      // Listed now, as for every signature here: anyone may have a key of their own for this DID, which says nothing for it.
      const { keys } = await allowedKeys(parseDid(did)!, this.#didFetcher());
      if (!keys.includes(formatKey(storedPublicKey(raw)))) throw new MintError("not-listed", `${did}'s DID document doesn't list your key for it now, or can't be read.`, 403);
      const op = parseDid(did)?.method === "key" ? await signMoveOp(did, to, (data) => signWithMintKey(key, data)) : undefined;
      console.log(JSON.stringify({ src: "alto-cloud", event: "mint-move-signed", did, to }));
      return { did, to, proof: toBase64Url(sig), ...(op ? { op } : {}) };
    });
  }

  /** The key `user` owns for `did`, when `to`'s live document names `did` as moved from: Mint helps only a move `to` takes. */
  async #movingTo(user: string, did: string, to: string): Promise<Held> {
    const h = this.#owned(user, did);
    const next = await readDidDocument(to, this.#didFetcher());
    if (next.doc === undefined || !movedFromDidDocument(next.doc, to).includes(did)) {
      throw new MintError("not-moved", `${to}'s DID document doesn't name ${did} as moved from (AltoMovedFrom or alsoKnownAs), or can't be read.`, 403);
    }
    return h;
  }

  heldRemove(user: string, did: string): Promise<Answer<unknown>> {
    return answer(() => {
      this.#owned(user, did);
      this.ctx.storage.kv.delete(this.#slot(user));
      console.log(JSON.stringify({ src: "alto-cloud", event: "mint-key-removed", did }));
      return { did, removed: true };
    });
  }

  heldShare(user: string, did: string, member: string, add: boolean): Promise<Answer<unknown>> {
    return answer(() => {
      const h = this.#owned(user, did);
      const members = add ? [...new Set([...h.members, member])].filter((m) => m !== h.owner) : h.members.filter((m) => m !== member);
      if (members.length > 50) throw new MintError("too-many", "A key is shared with at most 50 accounts.", 409);
      this.ctx.storage.kv.put(this.#slot(user), { ...h, members } satisfies Held);
      return { did, members: members.length };
    });
  }

  heldSign(user: string, did: string, wbn: Uint8Array): Promise<Answer<Signed>> {
    return answer(() => this.#heldSign(user, did, wbn));
  }

  async #heldSign(user: string, did: string, wbn: Uint8Array): Promise<Signed> {
    const h = await this.#signing(user, did);
    const pkcs8 = fromBase64(await openKey(await keysKey(aiKeysSecret(this.env)), heldSeal(did), h.sealed));
    const raw = fromBase64(h.publicRaw);
    const key = await importMintPrivateKey(pkcs8, raw);
    const bundle = await signBundle(wbn, did, [webCryptoSigner(key, raw)]);
    // The checks Alto and the App Store run, against the DID document as it is now: only a build that would run goes back.
    let hash: string;
    try {
      hash = (await verifyBundle(bundle, { fetcher: this.#didFetcher() })).bundleHash;
    } catch (e) {
      // Its checks throw VerifyError, and the DID's own (identity.ts) a plain Error: either way, nothing goes back.
      throw new MintError("refused", `Mint signed it, but it wouldn't run: ${e instanceof Error ? e.message : String(e)}`, 400);
    }
    const at = Date.now();
    const sig = await signWithMintKey(key, new TextEncoder().encode(partsProof(did, bundle.length, hash, at)));
    console.log(JSON.stringify({ src: "alto-cloud", event: "mint-signed", did, bytes: bundle.length }));
    return { bundle, did, hash, proof: `at=${at}&sig=${toBase64Url(sig)}` };
  }

  heldParts(user: string, did: string, step: SignParts): Promise<Answer<unknown>> {
    return answer(() => this.#heldParts(user, did, step));
  }

  async #heldParts(user: string, did: string, step: SignParts): Promise<unknown> {
    const h = await this.#signing(user, did);
    const kv = this.ctx.storage.kv;
    const bucket = this.env.BLOBS;
    if (!bucket) throw new MintError("no-parts", "This cloud can't sign builds in parts.", 501);
    const now = Date.now();
    type Open = { user: string; key: string; upload: string; size: number; expires: number };
    const uploads = () => kv.get<Record<string, Open>>("sign-parts") ?? {};
    const save = (u: Record<string, Open>) => kv.put("sign-parts", u);
    const opened = (id: string) => {
      const u = uploads()[id];
      if (!u || u.user !== user || u.expires < now) throw new MintError("no-upload", "That signing upload isn't open: start it again.", 404);
      return u;
    };
    if (step.step === "begin") {
      if (!Number.isSafeInteger(step.size) || step.size <= 0 || step.size > MAX_PARTS_BUNDLE_BYTES) throw new MintError("too-big", `A build is at most ${MAX_PARTS_BUNDLE_BYTES >> 30} GB.`, 413);
      // Ended or forgotten uploads go first: aborted in R2, which drops their parts.
      const gone = Object.entries(uploads()).filter(([, u]) => u.expires < now || u.user === user);
      for (const [, u] of gone) await bucket.resumeMultipartUpload(u.key, u.upload).abort().catch(() => {});
      const id = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
      const key = `mint-sign/${id}`;
      const upload = await bucket.createMultipartUpload(key);
      // Read again here: another account's upload may have begun while this one waited.
      const all = uploads();
      for (const [old] of gone) delete all[old];
      save({ ...all, [id]: { user, key, upload: upload.uploadId, size: step.size, expires: now + SIGN_PARTS_MS } });
      return { id, partBytes: BUNDLE_PART_BYTES, parts: Math.ceil(step.size / BUNDLE_PART_BYTES) };
    }
    if (step.step === "part") {
      const u = opened(step.id);
      const count = Math.ceil(u.size / BUNDLE_PART_BYTES);
      const want = step.part === count ? u.size - (count - 1) * BUNDLE_PART_BYTES : BUNDLE_PART_BYTES;
      if (!Number.isSafeInteger(step.part) || step.part < 1 || step.part > count || step.bytes.length !== want) {
        throw new MintError("bad-part", `Part ${step.part} of ${count} is ${want} bytes.`, 400);
      }
      return { etag: (await bucket.resumeMultipartUpload(u.key, u.upload).uploadPart(step.part, step.bytes)).etag };
    }
    const u = opened(step.id);
    // Ending it ends the upload, whatever comes of it.
    const rest = uploads();
    delete rest[step.id];
    save(rest);
    try {
      let size: number;
      try {
        ({ size } = await bucket.resumeMultipartUpload(u.key, u.upload).complete(step.etags.map((etag, i) => ({ partNumber: i + 1, etag }))));
      } catch (e) {
        await bucket.resumeMultipartUpload(u.key, u.upload).abort().catch(() => {});
        throw new MintError("bad-parts", `These parts don't make the build: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (size !== u.size) throw new MintError("bad-parts", `The parts make ${size} bytes, not the ${u.size} the upload began with.`);
      const staged = async (start: number, end: number) => {
        const stop = Math.min(end, size);
        if (start >= stop) return new Uint8Array(0);
        const o = await bucket.get(u.key, { range: { offset: start, length: stop - start } });
        return new Uint8Array(await o!.arrayBuffer());
      };
      // The unsigned head: the section table, its hashes, the primary page and the manifest that names the app.
      let headBytes = await staged(0, HEAD_READ);
      let app;
      for (;;) {
        try {
          app = parseAppHead(headBytes);
          break;
        } catch (e) {
          const need = e instanceof FormatError && e.truncated ? Math.min(Math.max(headBytes.length * 4, e.need ?? 0), MAX_HEAD) : 0;
          if (need <= headBytes.length || headBytes.length >= size) throw new MintError("not-a-bundle", "Send the build as an unsigned Alto bundle (alto pack writes one).");
          headBytes = await staged(0, need);
        }
      }
      if (app.signatures.length) throw new MintError("not-a-bundle", "Send the build unsigned: Mint signs it.");
      const named = bootManifestInfo(app.manifest).did;
      if (named !== did) throw new MintError("no-did", `The bundle's manifest names ${named ?? "no app"} (alto.did), not ${did}: Mint signs as the app its manifest names.`);
      const pkcs8 = fromBase64(await openKey(await keysKey(aiKeysSecret(this.env)), heldSeal(did), h.sealed));
      const raw = fromBase64(h.publicRaw);
      const key = await importMintPrivateKey(pkcs8, raw);
      const [pair] = await signatures(app.buildHash, [webCryptoSigner(key, raw)]);
      let layout: ReturnType<typeof resignedLayout>;
      try {
        layout = resignedLayout(headBytes, size, [pair!]);
      } catch (e) {
        throw new MintError("not-a-bundle", e instanceof Error ? e.message : String(e));
      }
      // The signed build, as the author's machine will put it together: the new head, the staged responses, its length.
      const L = layout.head.length;
      const body = layout.to - layout.from;
      const read = async (start: number, end: number) => {
        const stop = Math.min(end, layout.size);
        if (start >= stop) return new Uint8Array(0);
        const out = new Uint8Array(stop - start);
        if (start < L) out.set(layout.head.subarray(start, Math.min(stop, L)));
        const from = Math.max(start, L);
        const to = Math.min(stop, L + body);
        if (to > from) out.set(await staged(layout.from + from - L, layout.from + to - L), from - start);
        if (stop > L + body) out.set(layout.trailer.subarray(Math.max(start, L + body) - L - body, stop - L - body), Math.max(start, L + body) - start);
        return out;
      };
      // The App Store's own check of a build sent in parts, by ranges.
      try {
        await verifyDeployRange({ read }, { fetcher: this.#didFetcher(), frontendOnly: true });
      } catch (e) {
        throw new MintError("refused", `Mint signed it, but it wouldn't run: ${e instanceof Error ? e.message : String(e)}`, 400);
      }
      const hash = hex(app.buildHash);
      const at = Date.now();
      const sig = await signWithMintKey(key, new TextEncoder().encode(partsProof(did, layout.size, hash, at)));
      console.log(JSON.stringify({ src: "alto-cloud", event: "mint-signed", did, bytes: layout.size, parts: step.etags.length }));
      return { did, signature: [pair![0], toBase64Url(pair![1])], hash, proof: `at=${at}&sig=${toBase64Url(sig)}` } satisfies SignedParts;
    } finally {
      await bucket.delete(u.key).catch(() => {});
    }
  }

  heldSignSecrets(user: string, did: string, payload: Uint8Array): Promise<Answer<{ did: string; sig: string }>> {
    return answer(async () => {
      const h = await this.#signing(user, did);
      let text: string;
      try {
        text = readPayload(payload, did).text;
      } catch (e) {
        if (e instanceof SecretsError) throw new MintError("bad-secrets", e.message, e.status);
        throw e;
      }
      const pkcs8 = fromBase64(await openKey(await keysKey(aiKeysSecret(this.env)), heldSeal(did), h.sealed));
      const raw = fromBase64(h.publicRaw);
      const key = await importMintPrivateKey(pkcs8, raw);
      const sig = await signWithMintKey(key, new TextEncoder().encode(text));
      // The check the cloud and hosts run, against the DID document as it is now: only an upload they'd take goes back.
      if (!(await signedByDid(did, text, sig, this.#didFetcher()))) {
        throw new MintError("not-listed", `${did}'s DID document doesn't list the key Mint holds for it now, or can't be read.`, 403);
      }
      console.log(JSON.stringify({ src: "alto-cloud", event: "mint-signed-secrets", did }));
      return { did, sig: toBase64Url(sig) };
    });
  }

  /** Where `user`'s own key is kept: "held" is the first account's (the DID's one key, before each account had its own). */
  #slot(user: string): string {
    const kv = this.ctx.storage.kv;
    const own = `held:${user}`;
    const first = kv.get<Held>("held");
    return first?.owner === user || (!first && !kv.get<Held>(own)) ? "held" : own;
  }

  /** The keys `user` may sign with here, their own first; not-held when none, so nobody learns which DIDs Mint holds. */
  #held(user: string, did: string): Held[] {
    const kv = this.ctx.storage.kv;
    const all = [kv.get<Held>("held"), ...[...kv.list<Held>({ prefix: "held:" })].map(([, h]) => h)].filter((h) => h?.did === did) as Held[];
    const mine = [...all.filter((h) => h.owner === user), ...all.filter((h) => h.members.includes(user))];
    if (!mine.length) throw notHeld(did);
    return mine;
  }

  /** The key to sign with: of several, the first the DID's document lists now (another account may share one it never listed). */
  async #signing(user: string, did: string): Promise<Held> {
    const mine = this.#held(user, did);
    if (mine.length === 1) return mine[0]!;
    const { keys } = await allowedKeys(parseDid(did)!, this.#didFetcher());
    return mine.find((h) => keys.includes(formatKey(storedPublicKey(fromBase64(h.publicRaw))))) ?? mine[0]!;
  }

  #owned(user: string, did: string): Held {
    const [h] = this.#held(user, did);
    if (h!.owner !== user) throw new MintError("forbidden", `Only the key's owner manages Mint's key for ${did}.`, 403);
    return h!;
  }

  #didFetcher() {
    return didFetcher(this.env as never, (this.ctx as unknown as { exports: any }).exports);
  }

  // --- inside

  /** unlist (listed false) and relist: the store's catalog and the app's feed offer it or don't; nothing else changes. */
  #list(slug: string, listed: boolean): unknown {
    const unchanged = listed === !this.#app(slug).unlisted;
    if (!unchanged) {
      this.ctx.storage.sql.exec(`UPDATE apps SET unlisted = ? WHERE slug = ?`, listed ? null : Date.now(), slug);
      console.log(JSON.stringify({ src: "alto-cloud", event: listed ? "mint-relisted" : "mint-unlisted", app: slug }));
    }
    return { app: this.#listed(this.#app(slug)), ...(unchanged ? { unchanged: true } : {}) };
  }

  async #promote(user: string, slug: string, id: string): Promise<unknown> {
    if (!DEPLOYMENT_ID.test(id)) throw new MintError("bad-deployment", "Name the deployment by its id (d_…).", 400);
    const target = this.#deployment(id);
    if (!target || target.app !== slug) throw new MintError("no-deployment", `${slug} has no deployment ${id}.`, 404);
    const history = this.#promotions(slug);
    const kind = promotionKind(target, history);
    let promoted = target;
    // A build the cloud pruned (AppStore.#makeRoom) can't go live: the feed would link a bundle that isn't there.
    if (kind === "as-is" && !(await this.env.BUNDLES.head(bundleObject(mintUrls(mintOrigin(this.env), this.#store().slug, slug).did, target.hash)))) {
      throw new MintError("gone", `The cloud no longer keeps build ${target.build}, so Mint can't promote it. Deploy it again, then promote the new deployment.`, 410);
    }
    if (kind === "restamp") promoted = await this.#restampAs(user, target);
    // Another promotion went live while this one was checked or signed: putting it under that one would take production
    // backwards. The build stays a deployment, to promote on purpose.
    if (kind !== "current" && this.#promotions(slug)[0]?.deployment !== history[0]?.deployment) {
      throw new MintError("production-moved", `Production of ${slug} changed while this promotion was prepared; nothing was promoted. Look at production again, then promote deployment ${promoted.id} if it should still go live.`, 409);
    }
    if (kind !== "current") {
      this.ctx.storage.sql.exec(`INSERT INTO promotions (app, deployment, build, at, by) VALUES (?, ?, ?, ?, ?)`, slug, promoted.id, promoted.build, Date.now(), user);
      console.log(JSON.stringify({ src: "alto-cloud", event: "mint-promoted", app: slug, build: promoted.build, rollback: kind === "restamp" }));
    }
    return { production: { ...promoted, links: this.#links(slug, promoted.hash) }, ...(kind === "restamp" ? { rollbackOf: target.id } : {}), ...(kind === "current" ? { unchanged: true } : {}) };
  }

  /** An older deployment's contents as a new, higher build: what a rollback promotes. */
  async #restampAs(user: string, target: Deployment): Promise<Deployment> {
    const s = this.#store();
    const origin = mintOrigin(this.env);
    const urls = mintUrls(origin, s.slug, target.app);
    const row = this.#appRow(target.app)!;
    const build = row.next_build;
    this.ctx.storage.sql.exec(`UPDATE apps SET next_build = ? WHERE slug = ?`, build + 1, target.app);
    const kept = await this.env.BUNDLES.get(bundleObject(urls.did, target.hash));
    if (!kept) throw new MintError("gone", `The cloud no longer keeps build ${target.build}, so Mint can't go back to it.`, 410);
    const old = innerBundle(new Uint8Array(await kept.arrayBuffer()));
    const stamped = restamp(old, { did: urls.did, build, feed: urls.feed });
    const signed = await signBundle(stamped.wbn, urls.did, [await this.#signer(target.app)]);
    const record = await this.#keep(urls.did, signed);
    const d: Deployment = { id: newDeploymentId(), app: target.app, build, version: target.version, hash: record.bundleHash, created: Date.now(), by: user, rollbackOf: target.rollbackOf ?? target.id };
    if (target.note) d.note = target.note;
    this.#insert(d, stamped);
    return d;
  }

  /** Has the cloud's AppStore verify the signed build (the sandbox's own checks, against our DID document) and keep it. */
  async #keep(did: string, signed: Uint8Array) {
    try {
      // Kept whether or not it has a backend: Mint's builds are served by hash from here.
      // An app that moved to another DID builds there now; one that moved here keeps its store under the old DID.
      const to = await movedTo((this.ctx as unknown as { exports: any }).exports, did);
      if (to) throw new Error(`This app moved to ${to}.`);
      return await (await this.#appStore(did)).put(signed, did, { frontendOnly: true });
    } catch (e) {
      throw new MintError("refused", `The cloud refused the build: ${e instanceof Error ? e.message : String(e)}`, 400);
    }
  }

  async #appStore(did: string): Promise<AppStoreStub> {
    const exports = (this.ctx as unknown as { exports: any }).exports;
    return appStore(exports, await storageDid(exports, did));
  }

  /** The app's signer: P-384 key, made on first use (or rotated alongside a legacy Ed25519 key on next deploy). */
  async #signer(slug: string) {
    const sql = this.ctx.storage.sql;
    let row = sql.exec(`SELECT private_pkcs8, public_raw, p384_pkcs8, p384_raw FROM keys WHERE app = ?`, slug).toArray()[0];
    if (!row) {
      const { pkcs8, raw } = await generateP384Key();
      // Another deploy may have made it while this one awaited: the first one stays.
      sql.exec(`INSERT OR IGNORE INTO keys (app, private_pkcs8, public_raw, created) VALUES (?, ?, ?, ?)`, slug, pkcs8, raw, Date.now());
      row = sql.exec(`SELECT private_pkcs8, public_raw, p384_pkcs8, p384_raw FROM keys WHERE app = ?`, slug).one();
    }
    const existingRaw = new Uint8Array(row.public_raw as ArrayBuffer);
    if (existingRaw.length === 49) {
      const privateKey = await importMintPrivateKey(row.private_pkcs8 as ArrayBuffer, existingRaw);
      return webCryptoSigner(privateKey, existingRaw);
    }
    // Legacy Ed25519 app: generate a P-384 key alongside it so did.json lists both and new builds sign with P-384.
    if (!row.p384_raw) {
      const { pkcs8, raw } = await generateP384Key();
      sql.exec(`UPDATE keys SET p384_pkcs8 = ?, p384_raw = ? WHERE app = ? AND p384_raw IS NULL`, pkcs8, raw, slug);
      row = sql.exec(`SELECT p384_pkcs8, p384_raw FROM keys WHERE app = ?`, slug).one();
    }
    const p384Raw = new Uint8Array(row.p384_raw as ArrayBuffer);
    const privateKey = await importMintPrivateKey(row.p384_pkcs8 as ArrayBuffer, p384Raw);
    return webCryptoSigner(privateKey, p384Raw);
  }

  /** `listing`: the build's own name and description, from its manifest. */
  #insert(d: Deployment, listing: { name: string; description?: string }) {
    this.ctx.storage.sql.exec(
      `INSERT INTO deployments (id, app, build, version, hash, created, by, note, rollback_of, name, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      d.id,
      d.app,
      d.build,
      d.version,
      d.hash,
      d.created,
      d.by,
      d.note ?? null,
      d.rollbackOf ?? null,
      listing.name,
      listing.description ?? null,
    );
  }

  /** The name and description production's build carries; undefined for a deployment from before Mint kept them. */
  #listing(id: string): { name: string; description?: string } | undefined {
    const r = this.ctx.storage.sql.exec(`SELECT name, description FROM deployments WHERE id = ?`, id).toArray()[0];
    return typeof r?.name === "string" ? { name: r.name, ...(typeof r.description === "string" ? { description: r.description } : {}) } : undefined;
  }

  #links(app: string, hash: string): Links {
    const origin = mintOrigin(this.env);
    const bundle = bundleUrl(mintUrls(origin, this.#store().slug, app).did, hash);
    return { bundle, open: openLink(origin, bundle) };
  }

  #appRow(slug: string): AppRow | undefined {
    return this.ctx.storage.sql.exec(`SELECT slug, name, description, created, next_build, unlisted FROM apps WHERE slug = ?`, slug).toArray()[0] as never;
  }

  #app(slug: string) {
    const row = this.#appRow(slug);
    if (!row) throw new MintError("no-app", `Your store has no app ${slug}. Deploy it first: mint deploy --app ${slug}.`, 404);
    return row;
  }

  #listed(row: AppRow): MintApp {
    const origin = mintOrigin(this.env);
    const urls = mintUrls(origin, this.#store().slug, row.slug);
    const current = this.#promotions(row.slug)[0];
    const d = current && this.#deployment(current.deployment);
    const n = this.ctx.storage.sql.exec(`SELECT count(*) AS n FROM deployments WHERE app = ?`, row.slug).one().n as number;
    return {
      slug: row.slug,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      did: urls.did,
      feed: urls.feed,
      created: row.created,
      production: d ? { ...d, promoted: current.at, links: this.#links(row.slug, d.hash) } : null,
      deployments: n,
      ...(row.unlisted ? { unlisted: row.unlisted } : {}),
    };
  }

  #apps(): MintApp[] {
    return this.ctx.storage.sql
      .exec(`SELECT slug, name, description, created, next_build, unlisted FROM apps ORDER BY slug`)
      .toArray()
      .map((r) => this.#listed(r as never));
  }

  #deployment(id: string): Deployment | undefined {
    const r = this.ctx.storage.sql.exec(`SELECT * FROM deployments WHERE id = ?`, id).toArray()[0];
    return r ? toDeployment(r) : undefined;
  }

  /** Newest first: the newest 100, and production's after them when it is older. */
  #deployments(app: string): Deployment[] {
    const rows = this.ctx.storage.sql.exec(`SELECT * FROM deployments WHERE app = ? ORDER BY build DESC LIMIT 100`, app).toArray().map(toDeployment);
    const current = this.#promotions(app)[0]?.deployment;
    const production = current && !rows.some((d) => d.id === current) ? this.#deployment(current) : undefined;
    return production ? [...rows, production] : rows;
  }

  /** Newest first. */
  #promotions(app: string): Promotion[] {
    return this.ctx.storage.sql
      .exec(`SELECT deployment, build, at, by FROM promotions WHERE app = ? ORDER BY at DESC, rowid DESC LIMIT 100`, app)
      .toArray()
      .map((r) => ({ deployment: r.deployment as string, build: r.build as number, at: r.at as number, by: r.by as string }));
  }
}

function toDeployment(r: Record<string, unknown>): Deployment {
  return {
    id: r.id as string,
    app: r.app as string,
    build: r.build as number,
    version: r.version as string,
    hash: r.hash as string,
    created: r.created as number,
    by: r.by as string,
    ...(r.note ? { note: r.note as string } : {}),
    ...(r.rollback_of ? { rollbackOf: r.rollback_of as string } : {}),
  };
}
