import "dotenv/config";

export type Source = { nome: string; url: string };

// Feeds RSS de negócios/economia. URLs de feed mudam com o tempo:
// rode `npm run check-feeds` para ver quais estão respondendo.
const FEEDS_PADRAO: Source[] = [
  { nome: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" },
  { nome: "CNBC Economy", url: "https://www.cnbc.com/id/20910258/device/rss/rss.html" },
  { nome: "CNBC Finance", url: "https://www.cnbc.com/id/10000664/device/rss/rss.html" },
  { nome: "NYT Business", url: "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml" },
  { nome: "The Guardian Business", url: "https://www.theguardian.com/uk/business/rss" },
  { nome: "G1 Economia", url: "https://g1.globo.com/rss/g1/economia/" },
  { nome: "InfoMoney", url: "https://www.infomoney.com.br/feed/" },
  { nome: "Exame", url: "https://exame.com/feed/" },
];

// FEEDS="Nome A|https://a.xml;Nome B|https://b.xml" sobrescreve a lista padrão.
function lerFeeds(raw: string | undefined): Source[] {
  if (!raw?.trim()) return FEEDS_PADRAO;
  return raw
    .split(";")
    .map((par) => par.trim())
    .filter(Boolean)
    .map((par) => {
      const [nome, url] = par.split("|").map((p) => p.trim());
      if (!nome || !url) throw new Error(`FEEDS inválido: "${par}" (use Nome|url)`);
      return { nome, url };
    });
}

// `||` (e não `??`) de propósito: no GitHub Actions uma variável não definida
// chega como string vazia, e queremos cair no valor padrão.
const MODELO = process.env.LLM_MODEL || "openai/gpt-oss-20b";

export const config = {
  sources: lerFeeds(process.env.FEEDS),
  janelaHoras: Number(process.env.JANELA_HORAS || 24),
  maxItens: 30, // quantas notícias o modelo vê (controla tokens)
  maxPorFeed: 10, // evita que um feed prolífico domine a lista
  topN: 3,
  maxPassos: 6, // limite duro do loop do agent
  maxLeituras: 3, // quantas vezes o agent pode abrir artigos completos
  outputDir: process.env.OUTPUT_DIR || "output",
  historicoMax: 120, // arquivos de histórico mantidos (~30 dias a 4 execuções/dia)
  allowPrivateUrls: process.env.ALLOW_PRIVATE_URLS === "1", // só para testes
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, ""),
    apiKey: process.env.LLM_API_KEY || "",
    model: MODELO,
    // Folga para os tokens de "pensamento" dos modelos gpt-oss (a documentação do Groq diz que o padrão de 1024 pode ser baixo).
    maxTokens: Number(process.env.LLM_MAX_TOKENS || 4000),
    // gpt-oss aceita low | medium | high. "low" pensa menos e gasta menos cota.
    // Para outros modelos fica vazio e o parâmetro nem é enviado (ex.: Ollama).
    reasoningEffort: process.env.LLM_REASONING_EFFORT || (MODELO.includes("gpt-oss") ? "low" : ""),
    timeoutMs: 60_000,
    retryBaseMs: Number(process.env.LLM_RETRY_BASE_MS || 2000), // espera base entre tentativas (429/5xx)
  },
};
