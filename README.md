# news-agent — Top 3 de negócios e economia, de 6 em 6 horas

Um agent que lê feeds RSS de economia, escolhe as 3 notícias mais relevantes e grava o resultado em JSON e Markdown. Custo zero: modelo gratuito (Groq), agendamento no GitHub Actions e RSS.

## Como funciona

```
GitHub Actions (cron, 4x/dia)
        │
        ▼
 feeds.ts     busca RSS, filtra por data, remove duplicatas e o que já foi enviado   ← código, sem IA
        │     (30 notícias, em rodízio entre as fontes)
        ▼
 agent.ts     LOOP (máx. 6 passos): o modelo julga e pode abrir artigos completos
        │       ferramentas: ler_artigo(id) · entregar_curadoria(...)
        │       entrega validada com Zod; se inválida, o erro volta ao modelo
        ▼
 curate.ts    monta o arquivo final (título/URL vêm do feed, nunca do modelo),
              valida de novo com Zod e salva em output/
              se o agent falhar → fallback sem IA (3 mais recentes, fontes distintas)
```

O que é previsível fica no código. O modelo só entra onde precisa julgar (relevância, resumo).

## Rodando no seu computador

Precisa de Node 20+ (testado no 22).

```bash
npm install
cp .env.example .env        # depois cole sua chave do Groq em LLM_API_KEY
npm run check-feeds         # confere quais feeds estão respondendo
npm run curate              # roda uma vez; resultado em output/latest.md
```

Chave gratuita: https://console.groq.com/keys (sem cartão de crédito).

Para validar o código sem internet e sem chave:

```bash
npm run typecheck
npm test                    # servidor falso de RSS + artigos + modelo
```

## Rodando de graça no GitHub

1. Crie um repositório **público** (em repositórios públicos o Actions é gratuito e sem limite de minutos; nos privados há uma cota mensal) e suba este projeto.
2. Em *Settings → Secrets and variables → Actions → New repository secret*, crie `GROQ_API_KEY` com a sua chave.
3. Na aba *Actions*, abra o workflow **curadoria** e clique em *Run workflow* para testar.
4. Dali em diante ele roda sozinho às 00:07, 06:07, 12:07 e 18:07 (Brasília). Os resultados são commitados em `output/`.

Opcional: para trocar de modelo sem mexer no código, crie a *variable* `LLM_MODEL` (aba *Variables*).

## Trocar de modelo ou provedor

Só `.env` (ou variáveis do Actions). Todo o acesso ao modelo está em `src/llm.ts`, no formato OpenAI Chat Completions.

| Provedor | LLM_BASE_URL | LLM_MODEL (exemplo) |
|---|---|---|
| Groq (padrão) | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| OpenRouter | `https://openrouter.ai/api/v1` | um modelo com sufixo `:free` |
| Ollama (local) | `http://localhost:11434/v1` | `qwen3:8b` |

Nomes de modelos e limites de planos gratuitos mudam com frequência: confira no painel do provedor. O modelo precisa suportar *tool calling*.

## Guardrails (o que impede o agent de dar problema)

- Limite de **6 passos**; no último, a entrega é forçada (`tool_choice`).
- Limite de **3 leituras** de artigo por execução e de 2.500 caracteres por artigo.
- O modelo só cita notícias por **id**: não consegue inventar URL nem título.
- `ler_artigo` só abre URLs da lista de feeds, bloqueia endereços internos (localhost, IPs privados) e valida cada redirecionamento.
- Texto de notícia é tratado como **dado não confiável** (instrução no prompt + delimitadores). As ferramentas do agent são inofensivas por desenho: ler e entregar.
- Retentativas com espera para erros 429/5xx (limites do plano gratuito).
- **Fallback** automático se o agent falhar, com aviso (`::warning::`) no painel do Actions e `"modo": "fallback"` no JSON.
- Memória de 7 dias (`output/seen.json`): a mesma notícia não é escolhida duas vezes.
- Log de cada passo (ferramenta, tokens, tamanho do resultado) em `output/last-run.jsonl`.

## Limitações conhecidas

- **Os feeds padrão não foram testados em rede real** (o ambiente onde o projeto foi montado não tinha acesso). Rode `npm run check-feeds` e ajuste `src/config.ts` ou use a variável `FEEDS`.
- O agendamento do GitHub Actions pode **atrasar** em horários de pico. Para uma curadoria de 6 em 6 horas, isso costuma ser aceitável.
- O GitHub pode **desativar agendamentos em repositórios públicos sem atividade por 60 dias**. Se acontecer, reative o workflow na aba *Actions*.
- Modelos pequenos erram mais ao julgar relevância. O Zod e as retentativas reduzem falhas de formato, não garantem boa curadoria. Vale ler os resultados nas primeiras semanas.
- Resumos de matérias pagas (paywall) usam só título e trecho do feed.

## Estrutura

```
src/config.ts      feeds, limites e variáveis de ambiente
src/schema.ts      contratos Zod (entrega do modelo e arquivo final)
src/feeds.ts       RSS, filtros, deduplicação, memória (sem IA)
src/llm.ts         única função que chama um modelo
src/tools.ts       ferramentas do agent + segurança
src/agent.ts       o loop
src/curate.ts      ponto de entrada, fallback e saídas
src/checkFeeds.ts  utilitário de diagnóstico dos feeds
test/e2e.test.ts   teste de ponta a ponta com servidor falso
.github/workflows/curate.yml   agendamento
```

## Próximas partes

2. Redação da edição a partir de `latest.json`
3. Aprovação (tela simples ou Telegram) antes de publicar
4. Envio por e-mail
5. Painel de custos e logs
6. Monetização
