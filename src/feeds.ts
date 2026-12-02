import Parser from "rss-parser";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

// Tudo aqui é código determinístico (sem IA): buscar, filtrar, deduplicar.
// O que é previsível fica no código; o modelo só entra onde precisa julgar.

export type Item = {
  id: number;
  titulo: string;
  url: string;
  fonte: string;
  publicadoEm: string; // ISO
  trecho: string;
};

type Candidato = Omit<Item, "id"> & { ts: number; chaveUrl: string; chaveTitulo: string };

/** url normalizada -> ISO de quando foi escolhida (para não repetir entre execuções) */
export type Seen = Record<string, string>;

const parser = new Parser({
  timeout: 15_000,
  headers: { "User-Agent": "news-agent/0.1 (leitor RSS pessoal)" },
});

const ENTIDADES: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " ",
};

export function limparTexto(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (e) => ENTIDADES[e] ?? e)
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizarUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ocid|cmpid|mc_)/i.test(k)) u.searchParams.delete(k);
    }
    u.hostname = u.hostname.toLowerCase();
    return u.toString().replace(/\/$/, "");
  } catch {
    return raw.trim();
  }
}

function normalizarTitulo(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export async function buscarItens(
  seen: Seen,
  agora = Date.now(),
): Promise<{ itens: Item[]; erros: string[] }> {
  const resultados = await Promise.allSettled(
    config.sources.map(async (fonte) => ({ fonte, feed: await parser.parseURL(fonte.url) })),
  );

  const erros: string[] = [];
  const candidatos: Candidato[] = [];
  const limite = agora - config.janelaHoras * 3_600_000;

  resultados.forEach((r, i) => {
    const fonte = config.sources[i];
    if (r.status === "rejected") {
      erros.push(`${fonte.nome}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
      return;
    }
    for (const it of r.value.feed.items) {
      const titulo = limparTexto(it.title ?? "");
      const link = it.link?.trim();
      const ts = Date.parse(it.isoDate ?? it.pubDate ?? "");
      if (!titulo || !link || Number.isNaN(ts)) continue;
      if (ts < limite || ts > agora + 3_600_000) continue; // velha demais ou data absurda
      const chaveUrl = normalizarUrl(link);
      if (seen[chaveUrl]) continue; // já escolhida em execução anterior
      candidatos.push({
        titulo,
        url: link,
        fonte: fonte.nome,
        publicadoEm: new Date(ts).toISOString(),
        trecho: limparTexto(it.contentSnippet ?? it.content ?? it.summary ?? "").slice(0, 180),
        ts,
        chaveUrl,
        chaveTitulo: normalizarTitulo(titulo),
      });
    }
  });

  // Mais recentes primeiro; em duplicatas (mesma URL ou mesmo título) vale a primeira.
  candidatos.sort((a, b) => b.ts - a.ts);
  const urlsVistas = new Set<string>();
  const titulosVistos = new Set<string>();
  const unicos = candidatos.filter((c) => {
    if (urlsVistas.has(c.chaveUrl) || titulosVistos.has(c.chaveTitulo)) return false;
    urlsVistas.add(c.chaveUrl);
    titulosVistos.add(c.chaveTitulo);
    return true;
  });

  // Diversidade: no máximo `maxPorFeed` por fonte, escolhidas em rodízio entre as fontes.
  const filas = new Map<string, Candidato[]>();
  for (const c of unicos) {
    const fila = filas.get(c.fonte) ?? [];
    if (fila.length < config.maxPorFeed) fila.push(c);
    filas.set(c.fonte, fila);
  }
  const escolhidos: Candidato[] = [];
  for (let rodada = 0; escolhidos.length < config.maxItens; rodada++) {
    let adicionou = false;
    for (const fila of filas.values()) {
      const c = fila[rodada];
      if (c && escolhidos.length < config.maxItens) {
        escolhidos.push(c);
        adicionou = true;
      }
    }
    if (!adicionou) break;
  }
  escolhidos.sort((a, b) => b.ts - a.ts);

  const itens: Item[] = escolhidos.map((c, i) => ({
    id: i + 1,
    titulo: c.titulo,
    url: c.url,
    fonte: c.fonte,
    publicadoEm: c.publicadoEm,
    trecho: c.trecho,
  }));
  return { itens, erros };
}

// --- memória entre execuções: não repetir o que já foi escolhido ---------------

const arquivoSeen = () => path.join(config.outputDir, "seen.json");

export async function carregarSeen(agora = Date.now()): Promise<Seen> {
  try {
    const seen = JSON.parse(await readFile(arquivoSeen(), "utf8")) as Seen;
    const limite = agora - 7 * 24 * 3_600_000; // esquece o que tem mais de 7 dias
    return Object.fromEntries(Object.entries(seen).filter(([, iso]) => Date.parse(iso) >= limite));
  } catch {
    return {};
  }
}

export async function salvarSeen(seen: Seen): Promise<void> {
  await mkdir(config.outputDir, { recursive: true });
  await writeFile(arquivoSeen(), JSON.stringify(seen, null, 2));
}
