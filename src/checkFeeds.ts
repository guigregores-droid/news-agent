import Parser from "rss-parser";
import { config } from "./config.js";

// Utilitário: mostra quais feeds estão respondendo e quantos itens recentes cada um tem.
// Uso: npm run check-feeds
const parser = new Parser({ timeout: 15_000, headers: { "User-Agent": "news-agent/0.1 (leitor RSS pessoal)" } });
const limite = Date.now() - config.janelaHoras * 3_600_000;

let falhas = 0;
await Promise.all(
  config.sources.map(async (fonte) => {
    try {
      const feed = await parser.parseURL(fonte.url);
      const recentes = feed.items.filter((i) => Date.parse(i.isoDate ?? i.pubDate ?? "") >= limite).length;
      console.log(`OK    ${fonte.nome.padEnd(24)} ${feed.items.length} itens, ${recentes} nas últimas ${config.janelaHoras}h`);
    } catch (erro) {
      falhas++;
      console.log(`FALHA ${fonte.nome.padEnd(24)} ${erro instanceof Error ? erro.message : erro}`);
    }
  }),
);
if (falhas) console.log(`\n${falhas} feed(s) com problema. Ajuste a lista em src/config.ts ou use a variável FEEDS.`);
