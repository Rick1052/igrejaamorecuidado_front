import cors from "cors";
import express from "express";
import helmet from "helmet";
import { randomUUID } from "node:crypto";
import { access, copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { migrateSite } from "./migrate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
// Em produção DATA_DIR aponta para um volume persistente; o site.json do repositório serve de conteúdo inicial.
const seedFile = resolve(__dirname, "../data/site.json");
const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(__dirname, "../data");
const dataFile = resolve(dataDir, "site.json");
const uploadsDir = resolve(dataDir, "uploads");
// Pedidos de oração ficam fora do site.json: são dados pessoais e nunca saem pela rota pública /api/site.
const prayersFile = resolve(dataDir, "prayers.json");
const maxStoredPrayers = 5000;
const maxUploadBytes = 8 * 1024 * 1024;
const port = Number(process.env.PORT || 3333);
const adminEmail = process.env.ADMIN_EMAIL || "admin@iacguarapuava.com.br";
const adminPassword = process.env.ADMIN_PASSWORD || "iac-admin-2026";
const adminToken = process.env.ADMIN_TOKEN || "iac-local-admin-token";
const youtubeChannelId = process.env.YOUTUBE_CHANNEL_ID || "UCwVsHbMl-J0oXMkyOuqjU5A";
const youtubeCacheTtl = Number(process.env.YOUTUBE_CACHE_TTL_MS || 15 * 60 * 1000);
let youtubeCache: { expiresAt: number; sermons: Array<{ title: string; speaker: string; url: string; thumbnail: string }> } | null = null;
const instagramAccessToken = process.env.INSTAGRAM_ACCESS_TOKEN?.trim();
const instagramUserId = process.env.INSTAGRAM_USER_ID?.trim() || "me";
const instagramApiVersion = process.env.INSTAGRAM_API_VERSION?.trim();
const instagramCacheTtl = Number(process.env.INSTAGRAM_CACHE_TTL_MS || 30 * 60 * 1000);
type InstagramPost = { id: string; caption: string; mediaType: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM"; mediaUrl: string; thumbnailUrl: string; permalink: string; timestamp: string };
let instagramCache: { expiresAt: number; posts: InstagramPost[] } | null = null;

const serviceSchema = z.object({ day: z.string().min(1), title: z.string().min(1), time: z.string().min(1), note: z.string() });
const sermonSchema = z.object({ title: z.string().min(1), speaker: z.string(), url: z.url(), thumbnail: z.union([z.literal(""), z.url()]) });
// O admin informa só o link do Google Maps; lat/lng são preenchidos pela API (resolveCellCoordinates) ao salvar.
const cellSchema = z.object({ id: z.string().min(1), name: z.string().min(1), leaders: z.string(), address: z.string().min(1), phone: z.string(), mapsUrl: z.string().trim().default(""), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() });
const instagramResponseSchema = z.object({ data: z.array(z.object({ id: z.string(), caption: z.string().optional(), media_type: z.enum(["IMAGE", "VIDEO", "CAROUSEL_ALBUM"]), media_url: z.url(), thumbnail_url: z.url().optional(), permalink: z.url(), timestamp: z.string().optional() })) });
// Âncora da página inicial (#agenda), página interna (/sobre), endereço externo ou contato.
const linkUrl = z.string().regex(/^(#[\w-]+|\/[\w\-/]*|https?:\/\/\S+|mailto:\S+|tel:\S+)$/, "Use #secao, /pagina ou um endereço começando com https://");
const id = z.string().min(1).max(80);
const linkButtonSchema = z.object({ id, label: z.string().min(1), url: linkUrl });
const bannerSchema = z.object({
  id, enabled: z.boolean(), name: z.string().min(1), layout: z.enum(["art", "text"]),
  desktopImage: z.string(), mobileImage: z.string(), eyebrow: z.string(), title: z.string(), description: z.string(),
  buttons: z.array(linkButtonSchema).max(2)
});
const sectionSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), kind: z.enum(["about", "marquee", "schedule", "cells", "sermons", "faceToFace", "visit", "giving", "prayer", "instagram", "content"]), enabled: z.boolean(),
  eyebrow: z.string(), title: z.string(), text: z.string(), quote: z.string(), image: z.string(), theme: z.enum(["light", "soft", "dark"]),
  buttons: z.array(linkButtonSchema), items: z.array(z.object({ id, title: z.string(), text: z.string() }))
});
const reservedSlugs = ["admin", "api", "uploads", "_next", "icon.svg"];
const pageSchema = z.object({
  id, slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "O endereço da página deve ter só letras minúsculas, números e hífens").refine(slug => !reservedSlugs.includes(slug), "Esse endereço é reservado pelo sistema"),
  title: z.string().min(1), description: z.string(), enabled: z.boolean(),
  sections: z.array(sectionSchema.extend({ kind: z.literal("content") }))
});
const menuItemSchema = z.object({ id, label: z.string().min(1), url: linkUrl, highlight: z.boolean() });
const faceEventSchema = z.object({ title: z.string().min(1), date: z.string(), url: z.url(), cardImage: z.string() });
const siteSchema = z.object({
  banners: z.array(bannerSchema),
  sections: z.array(sectionSchema),
  pages: z.array(pageSchema),
  menu: z.array(menuItemSchema),
  faceToFace: z.object({ men: faceEventSchema, women: faceEventSchema }),
  services: z.array(serviceSchema).min(1),
  sermons: z.array(sermonSchema),
  cells: z.array(cellSchema),
  links: z.object({ instagramChurch: z.url(), instagramPastor: z.url(), youtube: z.url(), cells: z.url(), linktree: z.url(), conference: z.url() }),
  contact: z.object({ address: z.string().min(1), whatsapp: z.string() }),
  giving: z.object({ pixKeyType: z.enum(["CNPJ", "CPF", "E-mail", "Telefone", "Chave aleatória"]), pixKey: z.string(), pixCopyPaste: z.string().default(""), qrCode: z.string().default(""), bankName: z.string(), agency: z.string(), account: z.string(), accountHolder: z.string(), document: z.string() })
    .default({ pixKeyType: "CNPJ", pixKey: "", pixCopyPaste: "", qrCode: "", bankName: "", agency: "", account: "", accountHolder: "", document: "" })
}).superRefine((site, context) => {
  const duplicated = (values: string[]) => values.find((value, index) => values.indexOf(value) !== index);
  const slug = duplicated(site.pages.map(page => page.slug));
  if (slug) context.addIssue({ code: "custom", path: ["pages"], message: `Já existe uma página com o endereço /${slug}.` });
  const sectionId = duplicated([...site.sections, ...site.pages.flatMap(page => page.sections)].map(section => section.id));
  if (sectionId) context.addIssue({ code: "custom", path: ["sections"], message: `A seção ${sectionId} está duplicada.` });
});

const prayerStatusSchema = z.enum(["new", "praying", "done"]);
// Pedidos de oração e testemunhos usam o mesmo arquivo; "kind" separa os dois. Registros antigos viram "prayer".
const prayerKindSchema = z.enum(["prayer", "testimony"]);
const prayerSchema = z.object({
  id: z.string(), kind: prayerKindSchema.default("prayer"), name: z.string(), contact: z.string(), request: z.string(),
  allowPublish: z.boolean().default(false),
  status: prayerStatusSchema, createdAt: z.string(), updatedAt: z.string()
});
type Prayer = z.infer<typeof prayerSchema>;
const newPrayerSchema = z.object({
  kind: prayerKindSchema.default("prayer"),
  name: z.string().trim().max(80, "O nome pode ter até 80 caracteres.").default(""),
  contact: z.string().trim().max(120, "O contato pode ter até 120 caracteres.").default(""),
  request: z.string().trim().min(3, "Escreva a sua mensagem.").max(4000, "O texto pode ter até 4.000 caracteres."),
  // Só vale para testemunho: a pessoa autoriza a igreja a compartilhar no culto ou nas redes.
  allowPublish: z.boolean().default(false),
  // Campo invisível no formulário: só robôs o preenchem.
  website: z.string().optional()
});

async function readPrayers(): Promise<Prayer[]> {
  try { return z.array(prayerSchema).parse(JSON.parse(await readFile(prayersFile, "utf8"))); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

// Gravações em fila: dois pedidos chegando juntos não podem sobrescrever um ao outro.
let prayersQueue: Promise<unknown> = Promise.resolve();
function updatePrayers<T>(change: (prayers: Prayer[]) => { prayers: Prayer[]; result: T }): Promise<T> {
  const run = prayersQueue.then(async () => {
    const { prayers, result } = change(await readPrayers());
    const temporary = `${prayersFile}.tmp`;
    await writeFile(temporary, JSON.stringify(prayers, null, 2), "utf8");
    await rename(temporary, prayersFile);
    return result;
  });
  prayersQueue = run.catch(() => undefined);
  return run;
}

// Limite simples por IP para o formulário público: 5 pedidos a cada 10 minutos.
const prayerHits = new Map<string, number[]>();
function allowPrayerFrom(ip: string) {
  const windowMs = 10 * 60 * 1000;
  const now = Date.now();
  const recent = (prayerHits.get(ip) ?? []).filter(time => now - time < windowMs);
  if (recent.length >= 5) { prayerHits.set(ip, recent); return false; }
  recent.push(now);
  prayerHits.set(ip, recent);
  if (prayerHits.size > 10000) prayerHits.clear();
  return true;
}

const googleMapsHosts = /^(maps\.app\.goo\.gl|goo\.gl|(www\.|maps\.)?google\.com(\.br)?|consent\.google\.com)$/;

function isGoogleMapsUrl(url: URL) {
  return url.protocol === "https:" && googleMapsHosts.test(url.hostname);
}

function validPoint(lat: number, lng: number) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

// Procura coordenadas no texto do link (ou da página): o pino do lugar (!3d…!4d…) vale mais que o centro da tela (@lat,lng).
function extractCoordinates(text: string) {
  let decoded = text.replace(/\+/g, " ");
  try { decoded = decodeURIComponent(decoded); } catch { /* mantém o texto original */ }
  const number = "(-?\\d{1,3}\\.\\d+)";
  const patterns = [
    new RegExp(`!3d${number}!4d${number}`),
    new RegExp(`[?&](?:q|query|ll|destination|center|daddr)=(?:loc:)?\\s*${number}\\s*,\\s*${number}`),
    new RegExp(`/@${number},${number}`),
    new RegExp(`/(?:place|search|dir)/${number}\\s*,\\s*${number}`)
  ];
  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    const point = match && validPoint(Number(match[1]), Number(match[2]));
    if (point) return point;
  }
  return null;
}

// Texto do lugar dentro de um link do Google Maps sem coordenadas (?q=Rua X, 67 ou /place/Rua+X,+67/).
function extractPlaceText(url: URL) {
  for (const key of ["q", "query", "destination", "daddr"]) {
    const value = url.searchParams.get(key)?.trim();
    if (value) return value;
  }
  const match = url.pathname.match(/\/maps\/(?:place|search|dir\/[^/]*)\/([^/@]+)/);
  if (!match) return "";
  try { return decodeURIComponent(match[1].replace(/\+/g, " ")).trim(); } catch { return ""; }
}

// Segue os redirecionamentos de links curtos (maps.app.goo.gl) sem sair dos domínios do Google.
// Devolve o ponto do link ou, se o link só tiver o texto do endereço, esse texto para buscar no OpenStreetMap.
async function resolveMapsLink(link: string): Promise<{ point: { lat: number; lng: number } } | { place: string } | null> {
  let url: URL;
  try { url = new URL(link); } catch { return null; }
  if (!isGoogleMapsUrl(url)) return null;
  for (let hop = 0; hop < 6; hop++) {
    const point = extractCoordinates(url.href);
    if (point) return { point };
    const response = await fetch(url, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (IACGuarapuavaSite)" }, signal: AbortSignal.timeout(8000) });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      const next = new URL(location, url);
      // A tela de consentimento carrega o destino real no parâmetro "continue".
      const target = next.hostname === "consent.google.com" && next.searchParams.get("continue") ? new URL(next.searchParams.get("continue")!) : next;
      if (!isGoogleMapsUrl(target)) return null;
      url = target;
      continue;
    }
    // Sem coordenadas no link: a página do Google traz só o centro da cidade, então o endereço vai para o OpenStreetMap.
    return response.ok ? { place: extractPlaceText(url) } : null;
  }
  return null;
}

// Busca de endereço no OpenStreetMap (Nominatim). A política de uso pede no máximo 1 consulta por segundo.
let lastGeocodeAt = 0;
async function geocodeAddress(text: string) {
  const query = text.trim();
  if (!query) return null;
  const wait = lastGeocodeAt + 1100 - Date.now();
  if (wait > 0) await new Promise(done => setTimeout(done, wait));
  lastGeocodeAt = Date.now();
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "br");
  url.searchParams.set("q", query);
  const response = await fetch(url, { headers: { "User-Agent": "IACGuarapuavaSite/1.0", "Accept-Language": "pt-BR" }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const [first] = z.array(z.object({ lat: z.string(), lon: z.string() })).parse(await response.json());
  return first ? validPoint(Number(first.lat), Number(first.lon)) : null;
}

async function locateCell(cell: { mapsUrl: string; address: string }) {
  const result = await resolveMapsLink(cell.mapsUrl).catch(() => null);
  if (!result) return null;
  if ("point" in result) return result.point;
  // Tenta o endereço do link e, se o OpenStreetMap não achar, o endereço cadastrado na célula.
  for (const text of new Set([result.place, cell.address])) {
    const point = await geocodeAddress(text).catch(() => null);
    if (point) return point;
  }
  return null;
}

class CellLocationError extends Error {}

async function resolveCellCoordinates(data: z.infer<typeof siteSchema>, previous?: z.infer<typeof siteSchema>) {
  for (const cell of data.cells) {
    const before = previous?.cells.find(item => item.id === cell.id);
    // Link igual ao já salvo: reaproveita as coordenadas sem consultar o Google de novo.
    if (before && before.mapsUrl === cell.mapsUrl && before.lat !== undefined && before.lng !== undefined) {
      cell.lat = before.lat;
      cell.lng = before.lng;
      continue;
    }
    if (!cell.mapsUrl) {
      if (cell.lat !== undefined && cell.lng !== undefined) continue;
      throw new CellLocationError(`Informe o link do Google Maps da célula "${cell.name}".`);
    }
    const point = await locateCell(cell);
    if (!point) throw new CellLocationError(`Não foi possível achar a localização no link do Google Maps da célula "${cell.name}". No Google Maps, toque e segure no local exato para marcar um alfinete, toque em Compartilhar e copie o link.`);
    cell.lat = point.lat;
    cell.lng = point.lng;
  }
}

async function readSite() {
  return siteSchema.parse(migrateSite(JSON.parse(await readFile(dataFile, "utf8"))));
}

async function writeSite(data: z.infer<typeof siteSchema>) {
  await mkdir(dirname(dataFile), { recursive: true });
  const temporary = `${dataFile}.tmp`;
  await writeFile(temporary, JSON.stringify(data, null, 2), "utf8");
  await rename(temporary, dataFile);
}

// Apaga do volume as imagens enviadas que o conteúdo publicado não usa mais.
// Arquivos recentes são mantidos para não apagar um upload ainda não publicado em outra aba do admin.
async function removeUnusedUploads(data: z.infer<typeof siteSchema>) {
  const content = JSON.stringify(data);
  const files = await readdir(uploadsDir).catch(() => [] as string[]);
  const graceMs = 60 * 60 * 1000;
  for (const file of files) {
    if (content.includes(`/uploads/${file}`)) continue;
    const path = resolve(uploadsDir, file);
    const { mtimeMs } = await stat(path);
    if (Date.now() - mtimeMs > graceMs) await unlink(path);
  }
}

// Valida pela assinatura do arquivo, não pelo Content-Type enviado pelo navegador.
function detectImageExtension(buffer: Buffer) {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.length > 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

function decodeXml(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

async function getLatestYoutubeSermons() {
  if (youtubeCache && youtubeCache.expiresAt > Date.now()) return youtubeCache.sermons;
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${youtubeChannelId}`;
  const feedResponse = await fetch(feedUrl, { headers: { "User-Agent": "IACGuarapuavaSite/1.0" }, signal: AbortSignal.timeout(8000) });
  if (!feedResponse.ok) throw new Error(`YouTube feed returned ${feedResponse.status}`);
  const xml = await feedResponse.text();
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 3);
  const sermons = entries.map((entry) => {
    const content = entry[1];
    const videoId = content.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1] || "";
    const title = decodeXml(content.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim() || "Ministração IAC");
    const thumbnail = content.match(/<media:thumbnail\s+url="([^"]+)"/)?.[1] || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const speaker = title.includes("|") ? title.split("|").at(-1)?.trim() || "IAC Guarapuava" : "IAC Guarapuava";
    return { title, speaker, url: `https://www.youtube.com/watch?v=${videoId}`, thumbnail };
  }).filter(sermon => !sermon.url.endsWith("="));
  if (!sermons.length) throw new Error("YouTube feed returned no videos");
  youtubeCache = { sermons, expiresAt: Date.now() + youtubeCacheTtl };
  return sermons;
}

async function getLatestInstagramPosts() {
  if (!instagramAccessToken) return [];
  if (instagramCache && instagramCache.expiresAt > Date.now()) return instagramCache.posts;
  const versionPath = instagramApiVersion ? `${instagramApiVersion.replace(/^\//, "").replace(/\/$/, "")}/` : "";
  const url = new URL(`https://graph.instagram.com/${versionPath}${encodeURIComponent(instagramUserId)}/media`);
  url.searchParams.set("fields", "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp");
  url.searchParams.set("limit", "6");
  const result = await fetch(url, { headers: { Authorization: `Bearer ${instagramAccessToken}`, "User-Agent": "IACGuarapuavaSite/1.0" }, signal: AbortSignal.timeout(8000) });
  if (!result.ok) throw new Error(`Instagram API returned ${result.status}`);
  const parsed = instagramResponseSchema.parse(await result.json());
  const posts = parsed.data.map(item => ({ id: item.id, caption: item.caption || "", mediaType: item.media_type, mediaUrl: item.media_url, thumbnailUrl: item.thumbnail_url || "", permalink: item.permalink, timestamp: item.timestamp || "" }));
  instagramCache = { posts, expiresAt: Date.now() + instagramCacheTtl };
  return posts;
}

const app = express();
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cors({ origin: process.env.WEB_URL?.split(",") || ["http://localhost:3000"] }));
app.use(express.json({ limit: "256kb" }));

app.get("/health", (_request, response) => response.json({ status: "ok" }));
app.get("/api/site", async (_request, response, next) => {
  try {
    const site = await readSite();
    try { site.sermons = await getLatestYoutubeSermons(); } catch (error) { console.warn("YouTube sync unavailable; using saved sermons.", error); }
    let instagramPosts: InstagramPost[] = [];
    try { instagramPosts = await getLatestInstagramPosts(); } catch (error) { console.warn("Instagram sync unavailable; using profile fallback.", error); }
    response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=900");
    response.json({ ...site, instagramPosts });
  } catch (error) { next(error); }
});

app.use("/uploads", express.static(uploadsDir, { immutable: true, maxAge: "365d", index: false }));

app.post("/api/auth/login", (request, response) => {
  const parsed = z.object({ email: z.email(), password: z.string() }).safeParse(request.body);
  if (!parsed.success || parsed.data.email !== adminEmail || parsed.data.password !== adminPassword) {
    response.status(401).json({ message: "E-mail ou senha inválidos." });
    return;
  }
  response.json({ token: adminToken });
});

app.put("/api/site", async (request, response, next) => {
  if (request.headers.authorization !== `Bearer ${adminToken}`) {
    response.status(401).json({ message: "Sessão inválida ou expirada." });
    return;
  }
  try {
    const data = siteSchema.parse(migrateSite(request.body));
    await resolveCellCoordinates(data, await readSite().catch(() => undefined));
    await writeSite(data);
    await removeUnusedUploads(data).catch(error => console.warn("Não foi possível limpar imagens antigas.", error));
    response.json(data);
  } catch (error) { next(error); }
});

// A sessão é conferida antes de ler o corpo para não aceitar 8 MB de quem não está autenticado.
function requireAdmin(request: express.Request, response: express.Response, next: express.NextFunction) {
  if (request.headers.authorization !== `Bearer ${adminToken}`) {
    response.status(401).json({ message: "Sessão inválida ou expirada." });
    return;
  }
  next();
}

app.post("/api/uploads", requireAdmin, express.raw({ type: () => true, limit: maxUploadBytes }), async (request, response, next) => {
  try {
    const buffer = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const extension = detectImageExtension(buffer);
    if (!extension) {
      response.status(415).json({ message: "Envie uma imagem JPG, PNG ou WebP." });
      return;
    }
    await mkdir(uploadsDir, { recursive: true });
    const fileName = `${randomUUID()}.${extension}`;
    await writeFile(resolve(uploadsDir, fileName), buffer);
    response.status(201).json({ url: `/uploads/${fileName}` });
  } catch (error) { next(error); }
});

app.post("/api/prayers", async (request, response, next) => {
  try {
    const data = newPrayerSchema.parse(request.body ?? {});
    if (data.website) { response.status(201).json({ ok: true }); return; }
    const forwarded = String(request.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
    if (!allowPrayerFrom(forwarded || request.ip || "unknown")) {
      response.status(429).json({ message: "Recebemos vários pedidos seguidos. Aguarde alguns minutos e tente novamente." });
      return;
    }
    const now = new Date().toISOString();
    const prayer: Prayer = {
      id: randomUUID(), kind: data.kind, name: data.name, contact: data.contact, request: data.request,
      allowPublish: data.kind === "testimony" && data.allowPublish, status: "new", createdAt: now, updatedAt: now
    };
    const saved = await updatePrayers(prayers => prayers.length >= maxStoredPrayers ? { prayers, result: false } : { prayers: [prayer, ...prayers], result: true });
    if (!saved) { response.status(503).json({ message: "Não foi possível registrar o pedido agora. Tente novamente mais tarde." }); return; }
    response.status(201).json({ ok: true });
  } catch (error) { next(error); }
});

app.get("/api/prayers", requireAdmin, async (_request, response, next) => {
  try {
    response.setHeader("Cache-Control", "no-store");
    response.json(await readPrayers());
  } catch (error) { next(error); }
});

app.patch("/api/prayers/:id", requireAdmin, async (request, response, next) => {
  try {
    const { status } = z.object({ status: prayerStatusSchema }).parse(request.body);
    const updated = await updatePrayers(prayers => {
      const index = prayers.findIndex(prayer => prayer.id === request.params.id);
      if (index < 0) return { prayers, result: null };
      const changed = [...prayers];
      changed[index] = { ...changed[index], status, updatedAt: new Date().toISOString() };
      return { prayers: changed, result: changed[index] };
    });
    if (!updated) { response.status(404).json({ message: "Pedido não encontrado." }); return; }
    response.json(updated);
  } catch (error) { next(error); }
});

app.delete("/api/prayers/:id", requireAdmin, async (request, response, next) => {
  try {
    const removed = await updatePrayers(prayers => {
      const remaining = prayers.filter(prayer => prayer.id !== request.params.id);
      return { prayers: remaining, result: remaining.length !== prayers.length };
    });
    if (!removed) { response.status(404).json({ message: "Pedido não encontrado." }); return; }
    // 200 com corpo (e não 204): o proxy do Next repassa o corpo e não aceita resposta 204.
    response.json({ ok: true });
  } catch (error) { next(error); }
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    response.status(400).json({ message: first ? `Revise os campos enviados: ${first.message} (${first.path.join(" › ")})` : "Revise os campos enviados.", issues: error.issues });
    return;
  }
  if (error instanceof CellLocationError) {
    response.status(400).json({ message: error.message });
    return;
  }
  if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
    response.status(413).json({ message: "A imagem deve ter no máximo 8 MB." });
    return;
  }
  console.error(error);
  response.status(500).json({ message: "Não foi possível concluir a operação." });
});

await mkdir(dataDir, { recursive: true });
await access(dataFile).catch(() => copyFile(seedFile, dataFile));

app.listen(port, () => console.log(`IAC API disponível em http://localhost:${port}`));
