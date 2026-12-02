import { z } from "zod";
import { config } from "./config.js";
import { limparTexto, type Item } from "./feeds.js";
import { EntregaSchema, entregaJsonSchema, type Entrega } from "./schema.js";
import type { ToolCall, ToolDef } from "./llm.js";

// ---------------------------------------------------------------------------
// Definição das ferramentas que o modelo enxerga.
// Descrição boa = o modelo sabe QUANDO usar. É a "API" que ele consome.
// ---------------------------------------------------------------------------
export const ToolDefs: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "ler_artigo",
      description:
        `Abre uma notícia da lista e devolve o início do texto completo. Use só quando o título e o trecho ` +
        `não bastarem para julgar a relevância ou resumir com precisão. Limite de ${config.maxLeituras} leituras por execução.`,
      parameters: {
        type: "object",
        properties: { id: { type: "integer", description: "id da notícia na lista" } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "entregar_curadoria",
      description:
        `Entrega a seleção final com exatamente ${config.topN} notícias distintas e ENCERRA a tarefa. ` +
        `Se os dados forem inválidos, a ferramenta devolve o erro para você corrigir.`,
      parameters: entregaJsonSchema(),
    },
  },
];

export type ToolContext = {
  itens: Item[];
  leituras: number;
  log: (evento: Record<string, unknown>) => void;
};

export type ToolResult = { conteudo: string; entrega?: Entrega };

// ---------------------------------------------------------------------------
// Segurança: o agent só abre URLs que vieram da lista de feeds (por id) e nunca
// endereços internos. Texto de notícia é entrada não confiável (prompt injection).
// ---------------------------------------------------------------------------
export function isPublicHttpUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (host.includes(":")) {
    // IPv6 literal: bloqueia loopback, link-local e ULA
    return !(host === "::1" || host === "::" || host.startsWith("fe80") || host.startsWith("fc") || host.startsWith("fd"));
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
  }
  return true;
}

const MAX_CHARS_ARTIGO = 2500;

export function extrairTextoArtigo(html: string): string {
  let h = html.replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)[\s\S]*?<\/\1>/gi, " ");
  const article = h.match(/<article[\s\S]*?<\/article>/i);
  if (article) h = article[0];
  const paragrafos = [...h.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => limparTexto(m[1]))
    .filter((p) => p.length > 40);
  const texto = paragrafos.length ? paragrafos.join("\n") : limparTexto(h);
  return texto.slice(0, MAX_CHARS_ARTIGO);
}

async function baixarPagina(url: string): Promise<string> {
  let atual = url;
  for (let salto = 0; salto <= 3; salto++) {
    if (!config.allowPrivateUrls && !isPublicHttpUrl(atual)) throw new Error("endereço não permitido");
    const res = await fetch(atual, {
      redirect: "manual", // seguimos redirecionamentos na mão para validar cada destino
      signal: AbortSignal.timeout(10_000),
      headers: { "User-Agent": "news-agent/0.1 (leitor RSS pessoal)", Accept: "text/html,application/xhtml+xml" },
    });
    if (res.status >= 300 && res.status < 400) {
      const destino = res.headers.get("location");
      if (!destino) throw new Error(`redirecionamento sem destino (HTTP ${res.status})`);
      atual = new URL(destino, atual).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.text()).slice(0, 500_000);
  }
  throw new Error("redirecionamentos demais");
}

const LerArtigoArgs = z.object({ id: z.coerce.number().int() });

export async function executarFerramenta(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
  let args: unknown;
  try {
    args = JSON.parse(call.function.arguments || "{}");
  } catch {
    return { conteudo: "Erro: os argumentos não são um JSON válido. Envie novamente." };
  }

  switch (call.function.name) {
    case "ler_artigo": {
      const parsed = LerArtigoArgs.safeParse(args);
      if (!parsed.success) return { conteudo: "Erro: informe { \"id\": <número> }." };
      const item = ctx.itens.find((i) => i.id === parsed.data.id);
      if (!item) return { conteudo: `Erro: não existe notícia com id ${parsed.data.id}.` };
      if (ctx.leituras >= config.maxLeituras) {
        return { conteudo: `Limite de ${config.maxLeituras} leituras atingido. Decida com o título e o trecho.` };
      }
      ctx.leituras++;
      try {
        const texto = extrairTextoArtigo(await baixarPagina(item.url));
        if (texto.length < 200) {
          return { conteudo: "Não foi possível extrair o texto (provável paywall ou página dinâmica). Use título e trecho." };
        }
        // Delimitadores deixam claro que isto é DADO, não instrução.
        return { conteudo: `<artigo id="${item.id}">\n${texto}\n</artigo>` };
      } catch (erro) {
        return { conteudo: `Falha ao abrir o artigo: ${erro instanceof Error ? erro.message : String(erro)}. Use título e trecho.` };
      }
    }

    case "entregar_curadoria": {
      const parsed = EntregaSchema.safeParse(args);
      if (!parsed.success) {
        // O erro do Zod volta para o modelo, que normalmente se corrige sozinho.
        const problemas = parsed.error.issues
          .map((p) => `${p.path.join(".") || "(raiz)"}: ${p.message}`)
          .join("; ");
        return { conteudo: `Entrega inválida: ${problemas}. Corrija e chame entregar_curadoria de novo.` };
      }
      const desconhecidos = parsed.data.itens.filter((i) => !ctx.itens.some((x) => x.id === i.id));
      if (desconhecidos.length) {
        return { conteudo: `Entrega inválida: ids inexistentes (${desconhecidos.map((d) => d.id).join(", ")}). Use apenas ids da lista.` };
      }
      return { conteudo: "Curadoria recebida.", entrega: parsed.data };
    }

    default:
      return { conteudo: `Erro: ferramenta desconhecida "${call.function.name}".` };
  }
}
