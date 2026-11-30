import { createPrismaClient } from "./index.js";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Russian FTS golden set for the built-in `russian` config (docs/35 §7).
 * Same expression as `document_extractions.search_tsv`: the first 200000
 * characters, `websearch_to_tsquery`. Synthetic text only.
 *
 * A miss is the real snowball limit, not a bug to paper over:
 * different stems (`расторжен` vs `расторгнут`, `истец` vs `истц`,
 * `постав` vs `поставк`) and legal synonyms are not the same lexeme.
 */
const CASES: ReadonlyArray<{ q: string; text: string; hit: boolean }> = [
  {
    q: "расторжение договора",
    text: "Стороны согласовали расторжение ДОГОВОРОМ аренды.",
    hit: true,
  },
  {
    q: "договором",
    text: "Договор аренды помещения подписан.",
    hit: true,
  },
  {
    q: "договоры",
    text: "Нужно подписать договор до конца месяца.",
    hit: true,
  },
  {
    q: "ДОГОВОР",
    text: "условия ДОГОВОРА остаются в силе.",
    hit: true,
  },
  {
    q: "договор и аренда",
    text: "Текст про договор аренды помещения и сроки.",
    hit: true,
  },
  {
    q: "неустойки",
    text: "Продавец обязан начислить неустойку.",
    hit: true,
  },
  {
    q: "аренду",
    text: "Стороны заключили договор аренды.",
    hit: true,
  },
  {
    q: "обязательства",
    text: "Сторона должна исполнить обязательство.",
    hit: true,
  },
  {
    q: "услуги",
    text: "Исполнитель обязан оказать услугу.",
    hit: true,
  },
  {
    q: "претензии",
    text: "Покупатель направил претензию поставщику.",
    hit: true,
  },
  {
    q: "сторонами",
    text: "Каждая сторона договора подписывает акт.",
    hit: true,
  },
  {
    q: "просрочки",
    text: "Поставщик допустил просрочку поставки.",
    hit: true,
  },
  {
    q: "актом",
    text: "Стороны составили акт приема-передачи.",
    hit: true,
  },
  {
    q: "приема-передачи",
    text: "Подписан акт приема-передачи помещения.",
    hit: true,
  },
  {
    q: "взыскании",
    text: "Заявлен иск о взыскании убытков.",
    hit: true,
  },
  {
    q: "убытков",
    text: "Истец требует взыскать убытки.",
    hit: true,
  },
  {
    q: "поставки",
    text: "Товар подлежит поставке на склад покупателя.",
    hit: true,
  },
  {
    q: "истца",
    text: "Представитель истцом подписал отзыв.",
    hit: true,
  },
  {
    q: "истцом",
    text: "Истец обратился в арбитражный суд.",
    hit: false,
  },
  {
    q: "расторжение",
    text: "Арендатор вправе расторгнуть договор.",
    hit: false,
  },
  {
    q: "расторжение",
    text: "Отказ от исполнения договора направляется письменно.",
    hit: false,
  },
  {
    q: "поставить",
    text: "Поставщик осуществляет поставку товара.",
    hit: false,
  },
  {
    q: "и в на",
    text: "Стороны подписали договор аренды.",
    hit: false,
  },
  {
    q: "неустойка",
    text: "За нарушение установлены штрафные санкции.",
    hit: false,
  },
  {
    q: "исковая давность",
    text: "Срок для обращения в суд составляет три года.",
    hit: false,
  },
];

describe("russian FTS golden set", () => {
  const prisma = createPrismaClient({ purpose: "migrator" });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it.each(CASES)("$q against the sample is $hit", async ({ q, text, hit }) => {
    const rows = await prisma.$queryRaw<Array<{ hit: boolean }>>`
      SELECT to_tsvector('russian', left(${text}, 200000))
        @@ websearch_to_tsquery('russian', ${q}) AS hit
    `;
    expect(rows[0]?.hit).toBe(hit);
  });
});
