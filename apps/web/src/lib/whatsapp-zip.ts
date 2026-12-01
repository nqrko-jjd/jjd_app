import { apiUpload } from './api';

/**
 * Lecture d'un zip directement dans le navigateur, sans le charger en mémoire : on lit le répertoire
 * central à la fin du fichier, puis on découpe chaque entrée (File.slice). Gère le ZIP64 (exports > 4 Go
 * ou nombreux fichiers). Les médias WhatsApp sont presque toujours « stockés » (non compressés) : leur
 * extraction ne coûte rien ; les entrées compressées passent par DecompressionStream('deflate-raw').
 */
interface ZipEntry { name: string; method: number; compSize: number; size: number; offset: number }

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);
const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, true));
const view = async (f: Blob, start: number, end: number) => new DataView(await f.slice(start, end).arrayBuffer());

async function readEntries(file: File): Promise<ZipEntry[]> {
  const tailLen = Math.min(file.size, 66_000 + 22);
  const tail = await view(file, file.size - tailLen, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Fichier zip illisible.');
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) {
    // ZIP64 : le localisateur est juste avant l'EOCD classique
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error('Zip64 illisible.');
    const z64 = u64(tail, loc + 8);
    const rec = await view(file, z64, z64 + 56);
    count = u64(rec, 32); cdSize = u64(rec, 40); cdOffset = u64(rec, 48);
  }
  const cd = await view(file, cdOffset, cdOffset + cdSize);
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (u32(cd, p) !== 0x02014b50) break;
    const method = u16(cd, p + 10);
    let compSize = u32(cd, p + 20), size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), commentLen = u16(cd, p + 32);
    let offset = u32(cd, p + 42);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    // champ extra ZIP64 (0x0001) : tailles / position réelles quand elles dépassent 4 Go
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = u16(cd, e), len = u16(cd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (compSize === 0xffffffff) { compSize = u64(cd, q); q += 8; }
        if (offset === 0xffffffff) { offset = u64(cd, q); }
      }
      e += 4 + len;
    }
    if (!name.endsWith('/')) out.push({ name, method, compSize, size, offset });
    p = eEnd + commentLen;
  }
  return out;
}

async function entryBlob(file: File, e: ZipEntry): Promise<Blob> {
  const h = await view(file, e.offset, e.offset + 30);
  if (u32(h, 0) !== 0x04034b50) throw new Error(`Entrée illisible : ${e.name}`);
  const start = e.offset + 30 + u16(h, 26) + u16(h, 28);
  const raw = file.slice(start, start + e.compSize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error(`Compression non gérée : ${e.name}`);
  return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
}

export interface WaResult { imported: { texts: number; photos: number; videos: number; audios: number; files: number; skipped: number }; warnings: string[] }

/** Import d'un export WhatsApp de n'importe quelle taille : discussion d'abord, puis les médias un par un. */
export async function importWhatsappZip(worksiteId: string, zip: File, onProgress: (msg: string) => void): Promise<WaResult> {
  const base = `/api/worksites/${worksiteId}/thread/import-whatsapp`;
  onProgress('Lecture du zip…');
  const entries = await readEntries(zip);
  const txts = entries.filter((e) => e.name.toLowerCase().endsWith('.txt'));
  const txt = txts.find((e) => /chat|discussion/i.test(e.name)) ?? txts[0];
  if (!txt) throw new Error('Aucun fichier .txt trouvé dans le zip (export de discussion WhatsApp attendu).');

  onProgress('Import de la discussion…');
  const fd = new FormData();
  fd.append('file', new File([await entryBlob(zip, txt)], 'chat.txt', { type: 'text/plain' }));
  const { importId, media } = await apiUpload<{ importId: string; media: string[] }>(`${base}?step=start`, fd);

  const wanted = new Set(media);
  const todo = entries.filter((e) => wanted.has(e.name.split('/').pop()!.toLowerCase()));
  let done = 0;
  const tooBig: string[] = [];
  for (const e of todo) {
    if (e.size > 480 * 1024 * 1024) { tooBig.push(e.name.split('/').pop()!); done++; continue; } // un seul média > 480 Mo : à joindre à part
    onProgress(`Envoi des médias : ${done + 1} / ${todo.length}…`);
    const name = e.name.split('/').pop()!;
    // une coupure réseau ponctuelle ne doit pas faire échouer tout l'import : 3 essais par média
    for (let attempt = 1; ; attempt++) {
      try {
        const f = new FormData();
        f.append('file', new File([await entryBlob(zip, e)], name));
        await apiUpload(`${base}?step=media&importId=${importId}`, f);
        break;
      } catch (err) {
        if (attempt >= 3 || /expiré/i.test((err as Error).message)) throw err;
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    done++;
  }
  onProgress('Finalisation…');
  const r = await apiUpload<WaResult>(`${base}?step=finish&importId=${importId}`, new FormData());
  const big = new Set(tooBig.map((n) => n.toLowerCase()));
  return { ...r, warnings: [...tooBig.map((n) => `${n} — trop lourd (> 480 Mo), à ajouter à part`), ...r.warnings.filter((w) => !big.has(w.split(' — ')[0]!))] };
}
