import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { CuradoriaSchema } from "../src/schema.js";
import { extrairTextoArtigo, isPublicHttpUrl } from "../src/tools.js";

// Teste de ponta a ponta SEM internet e SEM chave de API: um servidor local finge ser
// (1) os feeds RSS, (2) as páginas dos artigos e (3) o modelo de linguagem (roteirizado).

const raiz = path.resolve(import.meta.dirname, "..");

type Msg = { role: string; content?: string | null };
type Pedido = { messages: Msg[]; tool_choice?: unknown };
type Resposta = { message: Record<string, unknown> } | { status: number; body: string };

let base = "";
let server: http.Server;
let pedidos: Pedido[] = [];
let acessos: string[] = [];
let roteiro: (n: number, pedido: Pedido) => Resposta = () => ({ status: 500, body: "sem roteiro" });

const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toUTCString();
const rss = (itens: { t: string; l: string; h: number }[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>x</title><link>${base}</link><description>x</description>` +
  itens
    .map((i) => `<item><title>${i.t}</title><link>${i.l}</link><description>Trecho de ${i.t}</description><pubDate>${horasAtras(i.h)}</pubDate></item>`)
    .join("") +
  `</channel></rss>`;

/** Acha o id de uma notícia na lista enviada ao modelo, pelo texto do título. */
function idDe(pedido: Pedido, trecho: string): number {
  const conteudo = String(pedido.messages.find((m) => m.role === "user")?.content ?? "");
  const linha = conteudo.split("\n").find((l) => /^\[\d+\]/.test(l) && l.toLowerCase().includes(trecho.toLowerCase()));
  assert.ok(linha, `título não encontrado na lista: ${trecho}`);
  return Number(/^\[(\d+)\]/.exec(linha)![1]);
}

const chamada = (nome: string, args: unknown) => ({
  message: {
    content: null,
    tool_calls: [{ id: `call_${nome}`, type: "function", function: { name: nome, arguments: JSON.stringify(args) } }],
  },
});

const texto = "Parágrafo longo o bastante para passar do filtro de tamanho mínimo do extrator de texto. ";

before(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? "";
    acessos.push(url);
    const enviar = (status: number, tipo: string, corpo: string) => {
      res.writeHead(status, { "Content-Type": tipo });
      res.end(corpo);
    };

    if (url === "/feedA.xml") {
      return enviar(200, "application/rss+xml; charset=utf-8", rss([
        { t: "Fed mantém juros e sinaliza cortes em 2027", l: `${base}/artigo/fed`, h: 1 },
        { t: "Petróleo dispara após ataque a refinaria", l: `${base}/artigo/petroleo`, h: 3 },
        { t: "Notícia velha de dois dias atrás", l: `${base}/artigo/velha`, h: 48 },
      ]));
    }
    if (url === "/feedB.xml") {
      return enviar(200, "application/rss+xml; charset=utf-8", rss([
        { t: "Banco Central divulga dados de crédito", l: `${base}/artigo/credito`, h: 5 },
        { t: "Fed mantém juros (mesma URL, com rastreamento)", l: `${base}/artigo/fed?utm_source=newsletter`, h: 1 },
        { t: "PETRÓLEO DISPARA APÓS ATAQUE A REFINARIA", l: `${base}/outra-url/petroleo`, h: 3 },
      ]));
    }
    if (url.startsWith("/artigo/petroleo")) {
      return enviar(200, "text/html; charset=utf-8",
        `<html><nav>menu</nav><script>var x=1</script><article><p>${texto.repeat(6)}</p><p>${texto.repeat(3)}</p></article><footer>rodapé</footer></html>`);
    }
    if (url === "/v1/chat/completions") {
      let corpo = "";
      req.on("data", (d) => (corpo += d));
      req.on("end", () => {
        const pedido = JSON.parse(corpo) as Pedido;
        pedidos.push(pedido);
        const r = roteiro(pedidos.length, pedido);
        if ("status" in r) return enviar(r.status, "application/json", r.body);
        return enviar(200, "application/json", JSON.stringify({ choices: [{ message: r.message }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
      });
      return;
    }
    enviar(404, "text/plain", "não encontrado"); // inclui /feedC.xml: simula feed fora do ar
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => new Promise<void>((ok) => server.close(() => ok())));

function rodar(outputDir: string, extra: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  pedidos = [];
  acessos = [];
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--import", "tsx", "src/curate.ts"], {
      cwd: raiz,
      env: {
        ...process.env,
        FEEDS: `Fonte A|${base}/feedA.xml;Fonte B|${base}/feedB.xml;Fonte C|${base}/feedC.xml`,
        LLM_BASE_URL: `${base}/v1`,
        LLM_API_KEY: "chave-de-teste",
        LLM_MODEL: "modelo-falso",
        OUTPUT_DIR: outputDir,
        ALLOW_PRIVATE_URLS: "1",
        LLM_RETRY_BASE_MS: "5",
        ...extra,
      },
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => resolve({ code, out }));
  });
}

const lerJson = async (dir: string, arquivo: string) => JSON.parse(await readFile(path.join(dir, arquivo), "utf8"));

test("agent: lê artigo, corrige entrega inválida e publica; segunda execução não repete", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "news-agent-"));
  try {
    roteiro = (n, pedido) => {
      if (n === 1) return chamada("ler_artigo", { id: idDe(pedido, "Petróleo") });
      if (n === 2) {
        // Entrega inválida de propósito: só 2 itens e nota 11.
        return chamada("entregar_curadoria", {
          itens: [
            { id: idDe(pedido, "Fed"), resumo: "Resumo suficientemente longo para o schema.", porQueImporta: "Importa bastante.", nota: 11 },
            { id: idDe(pedido, "Petróleo"), resumo: "Outro resumo suficientemente longo.", porQueImporta: "Importa também.", nota: 8 },
          ],
        });
      }
      return chamada("entregar_curadoria", {
        itens: [
          { id: String(idDe(pedido, "Banco Central")), resumo: "O BC divulgou novos dados do crédito no país.", porQueImporta: "Mostra o ritmo da economia.", nota: "6" },
          { id: idDe(pedido, "Fed"), resumo: "O Fed manteve os juros e sinalizou cortes em 2027.", porQueImporta: "Move juros e câmbio globais.", nota: 9 },
          { id: idDe(pedido, "Petróleo"), resumo: "O petróleo disparou após ataque a uma refinaria.", porQueImporta: "Pressiona a inflação de combustíveis.", nota: 8 },
        ],
      });
    };

    const r1 = await rodar(dir);
    assert.equal(r1.code, 0, r1.out);

    // Lista enviada ao modelo: 3 itens (velha, duplicata por URL e por título ficaram de fora).
    const lista = String(pedidos[0].messages.find((m) => m.role === "user")?.content);
    assert.equal(lista.split("\n").filter((l) => /^\[\d+\]/.test(l)).length, 3, lista);
    assert.ok(!lista.includes("velha"));
    const cabecalhos = lista.split("\n").filter((l) => /^\[\d+\]/.test(l));
    assert.equal(cabecalhos.filter((l) => l.toLowerCase().includes("petróleo")).length, 1, `título duplicado deveria aparecer em 1 item só:\n${lista}`);
    assert.equal(cabecalhos.filter((l) => l.includes("Fed")).length, 1, "mesma URL com utm_ deveria ser tratada como uma só");

    // Loop: leu o artigo, recebeu o erro do Zod, corrigiu e entregou.
    assert.equal(pedidos.length, 3);
    assert.ok(pedidos[1].messages.some((m) => m.role === "tool" && String(m.content).includes("<artigo")));
    assert.ok(pedidos[2].messages.some((m) => m.role === "tool" && String(m.content).includes("Entrega inválida")));
    assert.equal(acessos.filter((a) => a === "/artigo/petroleo").length, 1);

    // Saída final válida, ordenada por nota, URLs vindas do feed (não do modelo).
    const cur = CuradoriaSchema.parse(await lerJson(dir, "latest.json"));
    assert.equal(cur.modo, "agent");
    assert.deepEqual(cur.itens.map((i) => i.nota), [9, 8, 6]);
    assert.equal(cur.itens[0].url, `${base}/artigo/fed`);
    assert.match(await readFile(path.join(dir, "latest.md"), "utf8"), /Top 3/);
    assert.equal(Object.keys(await lerJson(dir, "seen.json")).length, 3);

    // Segunda execução: tudo já foi enviado, então não chama o modelo nem altera a saída.
    const antes = await readFile(path.join(dir, "latest.json"), "utf8");
    const r2 = await rodar(dir);
    assert.equal(r2.code, 0, r2.out);
    assert.equal(pedidos.length, 0, "não deveria chamar o modelo sem notícias novas");
    assert.equal(await readFile(path.join(dir, "latest.json"), "utf8"), antes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("agent: se o modelo gera chamada malformada (tool_use_failed), pede de novo e segue", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "news-agent-"));
  try {
    roteiro = (n, pedido) => {
      if (n === 1) return { status: 400, body: JSON.stringify({ error: { code: "tool_use_failed", message: "Failed to call a function" } }) };
      return chamada("entregar_curadoria", {
        itens: ["Fed", "Petróleo", "Banco Central"].map((t, i) => ({
          id: idDe(pedido, t), resumo: `Resumo número ${i} com tamanho suficiente.`, porQueImporta: "Relevante para o leitor.", nota: 7 - i,
        })),
      });
    };
    const r = await rodar(dir);
    assert.equal(r.code, 0, r.out);
    assert.equal(pedidos.length, 2);
    assert.ok(pedidos[1].messages.some((m) => m.role === "user" && String(m.content).includes("malformada")));
    assert.equal((await lerJson(dir, "latest.json")).modo, "agent");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fallback: se o modelo estiver fora do ar, publica sem IA e avisa", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "news-agent-"));
  try {
    roteiro = () => ({ status: 500, body: "erro interno" });
    const r = await rodar(dir);
    assert.equal(r.code, 0, r.out);
    assert.equal(pedidos.length, 4, "deveria tentar 4 vezes antes de desistir");
    assert.match(r.out, /::warning::/);
    const cur = CuradoriaSchema.parse(await lerJson(dir, "latest.json"));
    assert.equal(cur.modo, "fallback");
    assert.equal(cur.itens.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("configuração: sem LLM_API_KEY falha com código 1 e mensagem clara", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "news-agent-"));
  try {
    const r = await rodar(dir, { LLM_API_KEY: "" });
    assert.equal(r.code, 1);
    assert.match(r.out, /LLM_API_KEY ausente/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("segurança: não abre endereços internos; extrator de texto ignora menu/script", () => {
  for (const ruim of ["http://localhost/x", "http://127.0.0.1/x", "http://10.0.0.5/x", "http://192.168.1.1/x", "http://172.20.0.1/x",
    "http://169.254.169.254/latest/meta-data", "http://[::1]/x", "file:///etc/passwd", "ftp://exemplo.com/x", "não é url"]) {
    assert.equal(isPublicHttpUrl(ruim), false, ruim);
  }
  for (const bom of ["https://www.bbc.co.uk/news/business", "http://exemplo.com.br/materia?id=1", "https://172.32.0.1/x"]) {
    assert.equal(isPublicHttpUrl(bom), true, bom);
  }
  const t = extrairTextoArtigo(`<nav>menu</nav><script>evil()</script><article><p>${texto}</p></article><footer>rodapé</footer>`);
  assert.ok(t.includes("Parágrafo longo") && !t.includes("menu") && !t.includes("evil") && !t.includes("rodapé"));
});
