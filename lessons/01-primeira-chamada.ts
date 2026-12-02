import "dotenv/config";

const resposta = await fetch("https://api.groq.com/openai/v1/chat/completions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.LLM_API_KEY}`,
  },
  body: JSON.stringify({
    model: "openai/gpt-oss-20b",
    messages: [
      { role: "system", content: "Você responde em português, de forma curta e simples." },
      { role: "user", content: "Explique em 2 frases o que é inflação." },
    ],
  }),
});

if (!resposta.ok) {
  console.error("Deu erro:", resposta.status, await resposta.text());
  process.exit(1);
}

const dados = await resposta.json();
console.log(dados.choices[0].message.content);
console.log("Tokens usados:", dados.usage);