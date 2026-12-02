import { config } from "./config.js";

// ÚNICO ponto do projeto que fala com um modelo de linguagem.
// Usa o formato "OpenAI Chat Completions", aceito por Groq, OpenRouter, Cerebras,
// Gemini (endpoint compatível), Ollama e outros. Para trocar de provedor basta
// mudar LLM_BASE_URL, LLM_MODEL e LLM_API_KEY no .env, sem mexer no código.

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolDef = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ToolChoice = "auto" | { type: "function"; function: { name: string } };

export type Usage = { prompt_tokens?: number; completion_tokens?: number };

export type ModelResponse = {
  message: { content: string | null; tool_calls?: ToolCall[] };
  usage?: Usage;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_TENTATIVAS = 4;

export async function chamarModelo(args: {
  messages: ChatMessage[];
  tools?: ToolDef[];
  toolChoice?: ToolChoice;
}): Promise<ModelResponse> {
  if (!config.llm.apiKey) {
    throw new Error("LLM_API_KEY ausente. Crie uma chave gratuita em https://console.groq.com/keys e coloque no .env");
  }

  const body = JSON.stringify({
    model: config.llm.model,
    messages: args.messages,
    tools: args.tools,
    tool_choice: args.tools ? (args.toolChoice ?? "auto") : undefined,
    temperature: 0.2,
    max_tokens: config.llm.maxTokens,
    reasoning_effort: config.llm.reasoningEffort || undefined,
  });

  for (let tentativa = 1; ; tentativa++) {
    let res: Response;
    try {
      res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.llm.apiKey}` },
        body,
        signal: AbortSignal.timeout(config.llm.timeoutMs),
      });
    } catch (erro) {
      if (tentativa >= MAX_TENTATIVAS) throw erro;
      await sleep(config.llm.retryBaseMs * 2 ** (tentativa - 1));
      continue;
    }

    if (res.ok) {
      const data = (await res.json()) as {
        choices?: { message?: ModelResponse["message"] }[];
        usage?: Usage;
      };
      const message = data.choices?.[0]?.message;
      if (!message) throw new Error("Resposta do modelo sem 'choices[0].message'");
      return { message, usage: data.usage };
    }

    // 429 (limite do plano gratuito) e 5xx merecem nova tentativa com espera.
    if ((res.status === 429 || res.status >= 500) && tentativa < MAX_TENTATIVAS) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const espera =
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : config.llm.retryBaseMs * 2 ** (tentativa - 1);
      await sleep(Math.min(espera, 30_000));
      continue;
    }

    const corpo = (await res.text()).slice(0, 500);
    throw new Error(`LLM HTTP ${res.status}: ${corpo}`);
  }
}
