import { z } from "zod";
import { config } from "./config.js";

// ---------------------------------------------------------------------------
// 1) O que o MODELO devolve (contrato da ferramenta `entregar_curadoria`).
//    O modelo só referencia notícias por id: ele não consegue inventar URLs.
//    `coerce` tolera modelos pequenos que mandam "8" (string) em vez de 8.
// ---------------------------------------------------------------------------
export const EntregaSchema = z
  .object({
    itens: z
      .array(
        z.object({
          id: z.coerce.number().int().describe("id da notícia, como aparece na lista"),
          resumo: z.string().min(20).max(400).describe("1 a 2 frases em português, só com fatos"),
          porQueImporta: z.string().min(10).max(250).describe("1 frase: por que isso importa ao leitor"),
          nota: z.coerce.number().int().min(1).max(10).describe("relevância de 1 a 10"),
        }),
      )
      .length(config.topN),
  })
  .refine((v) => new Set(v.itens.map((i) => i.id)).size === v.itens.length, {
    message: "os ids dos itens devem ser distintos",
  });

export type Entrega = z.infer<typeof EntregaSchema>;

// ---------------------------------------------------------------------------
// 2) O que o PROJETO produz (arquivo final). O código preenche título, url e
//    fonte a partir do id, então esses campos nunca vêm do modelo.
// ---------------------------------------------------------------------------
export const ItemSchema = z.object({
  titulo: z.string().min(1),
  url: z.url(),
  fonte: z.string().min(1),
  publicadoEm: z.string(),
  resumo: z.string().min(1).max(400),
  porQueImporta: z.string().min(1).max(250),
  nota: z.number().int().min(1).max(10),
});

export const CuradoriaSchema = z.object({
  geradoEm: z.string(),
  modo: z.enum(["agent", "fallback"]),
  modelo: z.string(),
  itens: z.array(ItemSchema).length(config.topN),
});

export type Curadoria = z.infer<typeof CuradoriaSchema>;

/** JSON Schema para descrever a ferramenta ao modelo (gerado do próprio Zod). */
export function entregaJsonSchema(): Record<string, unknown> {
  const { $schema: _ignorado, ...schema } = z.toJSONSchema(EntregaSchema) as Record<string, unknown>;
  return schema;
}
