import "dotenv/config";
import { z } from "zod";

const URL_API = "https://api.groq.com/openai/v1/chat/completions";
const MAX_PASSOS = 5;

class FalhaDeFerramenta extends Error {};

// Notícias FICTÍCIAS, só para a aula.
const noticias = [
  { id: 1, titulo: "Banco Central mantém juros e sinaliza cautela para os próximos meses" },
  { id: 2, titulo: "Dólar fecha em queda após dados de emprego mais fracos nos EUA" },
  { id: 3, titulo: "Rede de varejo anuncia demissão de 2 mil funcionários" },
  { id: 4, titulo: "Prefeitura inaugura nova praça no centro da cidade" },
  { id: 5, titulo: "Petróleo sobe 4% após tensão no Oriente Médio" },
];

// 1) O CONTRATO: como a entrega TEM que ser. Uma fonte única de verdade.
const EntregaSchema = z.object({
  itens: z
    .array(
      z.object({
        id: z.number().int().describe("id da notícia, como aparece na lista"),
        resumo: z.string().min(10).max(30).describe("resumo de 1 frase"),
        nota: z.number().int().min(1).max(10).describe("relevância de 1 a 10"),
      }),
    )
    .length(2),
});

// 2) O mesmo schema vira a descrição da ferramenta (o modelo vê as regras).
const { $schema: _ignorado, ...parametros } = z.toJSONSchema(EntregaSchema) as Record<string, unknown>;

const tools = [
  {
    type: "function",
    function: {
      name: "entregar_curadoria",
      description: "Entrega as 2 notícias mais relevantes para quem acompanha economia. Encerra a tarefa.",
      parameters: parametros,
    },
  },
];

async function chamarModelo(messages: unknown[]) {
  const resposta = await fetch(URL_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.LLM_API_KEY}`,
    },
    body: JSON.stringify({ model: process.env.LLM_MODEL, messages, tools }),
  });
    if (!resposta.ok) {
    const texto = await resposta.text();
    // Esse erro o modelo consegue corrigir; os outros (chave errada, limite...) são fatais.
    if (texto.includes("tool_use_failed")) throw new FalhaDeFerramenta(texto);
    console.error("Deu erro:", resposta.status, texto);
    process.exit(1);
  }
  const dados = await resposta.json();
  return dados.choices[0].message;
}

const lista = noticias.map((n) => `[${n.id}] ${n.titulo}`).join("\n");
const messages: unknown[] = [
  {
    role: "system",
    content: "Você é editor de uma newsletter de economia. Cite as notícias SOMENTE pelo id. Entregue usando a ferramenta entregar_curadoria.",
  },
  { role: "user", content: `Escolha as 2 notícias mais relevantes:\n\n${lista}` },
];

let terminou = false;

for (let passo = 1; passo <= MAX_PASSOS && !terminou; passo++) {
  console.log(`\n=== Passo ${passo} ===`);
    let resposta;
    try {
        resposta = await chamarModelo(messages);
    } catch (erro) {
        if (!(erro instanceof FalhaDeFerramenta)) throw erro;
        console.log("  O PRÓPRIO GROQ recusou a chamada (validou o schema antes do nosso Zod).");
        messages.push({
        role: "user",
        content: `Sua chamada de ferramenta foi recusada: ${erro.message.slice(0, 400)}. Corrija e tente de novo.`,
        });
        continue;
    }

  if (!resposta.tool_calls || resposta.tool_calls.length === 0) {
    console.log("(o modelo respondeu em texto, pedindo para usar a ferramenta)");
    messages.push({ role: "assistant", content: resposta.content ?? "" });
    messages.push({ role: "user", content: "Responda chamando a ferramenta entregar_curadoria." });
    continue;
  }

  messages.push({ role: "assistant", content: resposta.content ?? null, tool_calls: resposta.tool_calls });

  for (const pedido of resposta.tool_calls) {
    let resultado: string;

    // 3) VALIDAR: primeiro o JSON, depois o formato (Zod), depois as regras de negócio.
    let argumentos: unknown;
    try {
      argumentos = JSON.parse(pedido.function.arguments || "{}");
    } catch {
      argumentos = undefined;
    }

    const parsed = EntregaSchema.safeParse(argumentos);
    if (!parsed.success) {
      const problemas = parsed.error.issues.map((p) => `${p.path.join(".") || "(raiz)"}: ${p.message}`).join("; ");
      resultado = `Entrega inválida: ${problemas}. Corrija e chame entregar_curadoria de novo.`;
      console.log("  REJEITADO pelo Zod ->", problemas);
    } else {
      const ids = parsed.data.itens.map((i) => i.id);
      const inexistentes = ids.filter((id) => !noticias.some((n) => n.id === id));
      if (inexistentes.length > 0 || new Set(ids).size !== ids.length) {
        resultado = "Entrega inválida: use ids existentes da lista e sem repetir. Corrija e tente de novo.";
        console.log("  REJEITADO pelas regras de negócio -> ids:", ids);
      } else {
        console.log("  ACEITO. Entrega válida:");
        for (const item of parsed.data.itens) {
          const original = noticias.find((n) => n.id === item.id)!;
          console.log(`   - [${item.nota}/10] ${original.titulo}\n     resumo: ${item.resumo}`);
        }
        resultado = "Curadoria recebida.";
        terminou = true;
      }
    }
    messages.push({ role: "tool", tool_call_id: pedido.id, content: resultado });
  }
}

if (!terminou) console.log(`\nSem entrega válida em ${MAX_PASSOS} passos.`);