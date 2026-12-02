import "dotenv/config";

const URL_API = "https://api.groq.com/openai/v1/chat/completions";

// 1) A ferramenta: uma função comum do seu código (valor fictício, só para a aula)
function cotacaoDolar(): number {
  return 5.4;
}

// 2) A DESCRIÇÃO da ferramenta: é o que o modelo enxerga
const tools = [
  {
    type: "function",
    function: {
      name: "cotacao_dolar",
      description: "Devolve a cotação atual do dólar em reais. Use quando precisar converter dólares para reais.",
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

// 3) Uma pergunta que o modelo NÃO consegue responder sozinho
const messages: unknown[] = [{ role: "user", content: "Qual a capital da França?" }];

// 4) PRIMEIRA chamada: o modelo deve pedir a ferramenta
const resp1 = await chamarModelo(messages);
console.log("\n--- 1ª resposta do modelo ---");
console.log(JSON.stringify(resp1.tool_calls ?? resp1.content, null, 2));

if (!resp1.tool_calls) {
  console.log("\nO modelo respondeu direto, sem pedir a ferramenta.");
  process.exit(0);
}

// 5) Guardamos o pedido no histórico (o modelo não tem memória)
messages.push({ role: "assistant", content: resp1.content ?? null, tool_calls: resp1.tool_calls });

// 6) NÓS executamos a ferramenta e devolvemos o resultado, ligado ao pedido pelo id
for (const pedido of resp1.tool_calls) {
  if (pedido.function.name === "cotacao_dolar") {
    const resultado = cotacaoDolar();
    console.log(`\n>>> Executei cotacao_dolar() e o resultado foi ${resultado}`);
    messages.push({ role: "tool", tool_call_id: pedido.id, content: String(resultado) });
  }
}

// 7) SEGUNDA chamada: agora o modelo tem o número e pode responder
const resp2 = await chamarModelo(messages);
console.log("\n--- Resposta final ---");
console.log(resp2.content);