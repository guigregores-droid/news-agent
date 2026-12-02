import "dotenv/config";

const resposta = await fetch("https://api.groq.com/openai/v1/models", {
  headers: { Authorization: `Bearer ${process.env.LLM_API_KEY}` },
});

if (!resposta.ok) {
  console.error("Deu erro:", resposta.status, await resposta.text());
  process.exit(1);
}

const dados = (await resposta.json()) as { data: { id: string }[] };
const ids = dados.data.map((m) => m.id).sort();

console.log(`\nSua chave pode usar ${ids.length} modelos:\n`);
for (const id of ids) console.log(" -", id);