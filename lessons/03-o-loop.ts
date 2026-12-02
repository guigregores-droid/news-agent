import "dotenv/config";

const URL_API = "https://api.groq.com/openai/v1/chat/completions";
const MAX_PASSOS = 5; // GUARDRAIL: sem isso, um modelo confuso poderia rodar para sempre

// --- As ferramentas: um "catálogo" nome -> função (valores fictícios) ---
const catalogo: Record<string, number> = { notebook: 800, celular: 500, fone: 60 };

const ferramentas: Record<string, (args: any) => string> = {
  cotacao_dolar: () => "5.4",
  preco_em_dolar: ({ produto }) => {
    const preco = catalogo[String(produto).toLowerCase()];
    // Erro útil: diz ao modelo o que fazer, em vez de só falhar.
    return preco === undefined
      ? `Erro: produto "${produto}" não existe. Produtos disponíveis: ${Object.keys(catalogo).join(", ")}`
      : String(preco);
  },
};

// --- A descrição das ferramentas, que é o que o modelo enxerga ---
const tools = [
  {
    type: "function",
    function: {
      name: "preco_em_dolar",
      description: "Devolve o preço de um produto da loja, em dólares.",
      parameters: {
        type: "object",
        properties: { produto: { type: "string", description: "nome do produto, ex.: notebook" } },
        required: ["produto"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cotacao_dolar",
      description: "Devolve a cotação atual do dólar em reais.",
      parameters: { type: "object", properties: {} },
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
    console.error("Deu erro:", resposta.status, await resposta.text());
    process.exit(1);
  }
  const dados = await resposta.json();
  return dados.choices[0].message;
}

// --- O histórico: o "estado" do agent ---
const messages: unknown[] = [
  { role: "system", content: "Você responde em português. Use as ferramentas para obter preços e cotações. Nunca invente valores." },
  { role: "user", content: "Quanto custa um tablet em reais?" },
];

// --- O LOOP ---
let terminou = false;

for (let passo = 1; passo <= MAX_PASSOS; passo++) {
  console.log(`\n=== Passo ${passo} ===`);
  const resposta = await chamarModelo(messages);

  // Sem pedido de ferramenta = o modelo terminou. Fim do loop.
  if (!resposta.tool_calls || resposta.tool_calls.length === 0) {
    console.log("Resposta final:", resposta.content);
    terminou = true;
    break;
  }

  // Com pedido de ferramenta: guarda o pedido, executa, devolve o resultado. O loop continua.
  messages.push({ role: "assistant", content: resposta.content ?? null, tool_calls: resposta.tool_calls });

  for (const pedido of resposta.tool_calls) {
    const nome: string = pedido.function.name;
    let resultado: string;
    try {
      const args = JSON.parse(pedido.function.arguments || "{}");
      resultado = Object.hasOwn(ferramentas, nome) ? ferramentas[nome](args) : `Erro: a ferramenta "${nome}" não existe.`;
    } catch {
      resultado = "Erro: os argumentos não são um JSON válido.";
    }
    console.log(`  -> ${nome}(${pedido.function.arguments}) = ${resultado}`);
    messages.push({ role: "tool", tool_call_id: pedido.id, content: resultado });
  }
}

if (!terminou) console.log(`\nO agent atingiu o limite de ${MAX_PASSOS} passos sem dar a resposta final.`);