import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { executarAgent } from "./agent.js";
import { config } from "./config.js";
import { buscarItens, carregarSeen, normalizarUrl, salvarSeen, type Item } from "./feeds.js";
import { CuradoriaSchema, type Curadoria, type Entrega } from "./schema.js";

const linhasLog: string[] = [];
function log(evento: Record<string, unknown>): void {
  const linha = JSON.stringify({ t: new Date().toISOString(), ...evento });
  linhasLog.push(linha);
  console.log(`[${String(evento.evento ?? "log")}] ${linha}`);
}

/** Sem IA: pega as mais recentes, priorizando fontes diferentes. */
function escolherFallback(itens: Item[]): Entrega {
  const escolhidos: Item[] = [];
  const fontes = new Set<string>();
  for (const i of itens) {
    if (escolhidos.length < config.topN && !fontes.has(i.fonte)) {
      escolhidos.push(i);
      fontes.add(i.fonte);
    }
  }
  for (const i of itens) {
    if (escolhidos.length < config.topN && !escolhidos.includes(i)) escolhidos.push(i);
  }
  return {
    itens: escolhidos.map((i) => ({
      id: i.id,
      resumo: i.trecho || i.titulo,
      porQueImporta: "Selecionada automaticamente por recência (modo fallback, sem IA).",
      nota: 5,
    })),
  };
}

function montarCuradoria(entrega: Entrega, itens: Item[], modo: Curadoria["modo"]): Curadoria {
  const itensFinais = entrega.itens
    .map((e) => {
      const original = itens.find((i) => i.id === e.id)!; // ids já validados em tools.ts
      return {
        titulo: original.titulo,
        url: original.url,
        fonte: original.fonte,
        publicadoEm: original.publicadoEm,
        resumo: e.resumo,
        porQueImporta: e.porQueImporta,
        nota: e.nota,
      };
    })
    .sort((a, b) => b.nota - a.nota);
  // Validação final do arquivo que será publicado.
  return CuradoriaSchema.parse({
    geradoEm: new Date().toISOString(),
    modo,
    modelo: modo === "agent" ? config.llm.model : "nenhum",
    itens: itensFinais,
  });
}

function emMarkdown(c: Curadoria): string {
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
  const quando = (iso: string) => fmt.format(new Date(iso));
  const blocos = c.itens.map(
    (i, n) =>
      `## ${n + 1}. ${i.titulo}\n\n${i.resumo}\n\n**Por que importa:** ${i.porQueImporta}\n\n` +
      `Nota ${i.nota}/10 · ${i.fonte} · ${quando(i.publicadoEm)} · [Ler matéria](${i.url})\n`,
  );
  return (
    `# Top ${c.itens.length} — Negócios e Economia\n\n` +
    `_Atualizado em ${quando(c.geradoEm)} (Brasília) · modo: ${c.modo}${c.modo === "agent" ? ` · modelo: ${c.modelo}` : ""}_\n\n` +
    blocos.join("\n")
  );
}

async function salvarSaidas(c: Curadoria): Promise<void> {
  const historico = path.join(config.outputDir, "history");
  await mkdir(historico, { recursive: true });
  const json = JSON.stringify(c, null, 2);
  const carimbo = c.geradoEm.slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  await writeFile(path.join(config.outputDir, "latest.json"), json);
  await writeFile(path.join(config.outputDir, "latest.md"), emMarkdown(c));
  await writeFile(path.join(historico, `${carimbo}.json`), json);

  // Mantém só os arquivos de histórico mais recentes.
  const arquivos = (await readdir(historico)).filter((f) => f.endsWith(".json")).sort();
  for (const antigo of arquivos.slice(0, Math.max(0, arquivos.length - config.historicoMax))) {
    await rm(path.join(historico, antigo));
  }
}

async function main(): Promise<void> {
  if (!config.llm.apiKey) {
    throw new Error("LLM_API_KEY ausente. Crie uma chave gratuita em https://console.groq.com/keys e coloque no .env");
  }

  const seen = await carregarSeen();
  const { itens, erros } = await buscarItens(seen);
  log({ evento: "feeds", fontes: config.sources.length, itens: itens.length, erros });

  if (erros.length === config.sources.length) throw new Error("Nenhum feed respondeu. Rode `npm run check-feeds`.");
  if (itens.length < config.topN) {
    log({ evento: "poucos_itens", itens: itens.length });
    console.log("Itens insuficientes nesta execução; mantendo a curadoria anterior.");
    return;
  }

  let curadoria: Curadoria;
  try {
    const entrega = await executarAgent(itens, log);
    if (!entrega) throw new Error(`o agent não entregou em ${config.maxPassos} passos`);
    curadoria = montarCuradoria(entrega, itens, "agent");
  } catch (erro) {
    const motivo = erro instanceof Error ? erro.message : String(erro);
    log({ evento: "fallback", motivo });
    console.log(`::warning::Agent falhou (${motivo}). Usando fallback sem IA.`); // aparece no painel do GitHub Actions
    curadoria = montarCuradoria(escolherFallback(itens), itens, "fallback");
  }

  await salvarSaidas(curadoria);
  const agora = new Date().toISOString();
  for (const i of curadoria.itens) seen[normalizarUrl(i.url)] = agora;
  await salvarSeen(seen);
  await writeFile(path.join(config.outputDir, "last-run.jsonl"), linhasLog.join("\n") + "\n");
  console.log(`Pronto: ${config.outputDir}/latest.md (${curadoria.modo})`);
}

main().catch((erro) => {
  console.error(erro instanceof Error ? erro.message : erro);
  process.exit(1);
});
