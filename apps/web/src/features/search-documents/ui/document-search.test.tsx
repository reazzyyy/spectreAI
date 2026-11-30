import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { infiniteQueryOptions } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentSearch } from "./document-search";

const searchWorkspaceDocuments = vi.hoisted(() => vi.fn());

vi.mock("@/entities/document", async () => {
  const actual = await vi.importActual<typeof import("@/entities/document")>(
    "@/entities/document",
  );
  return {
    ...actual,
    workspaceSearchQueryOptions: (workspaceId: string, q: string) =>
      infiniteQueryOptions({
        queryKey: ["documents", "search", workspaceId, q] as const,
        initialPageParam: null as string | null,
        enabled: q.length > 0,
        getNextPageParam: () => undefined,
        queryFn: () => searchWorkspaceDocuments(workspaceId, q),
      }),
  };
});

function renderSearch() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DocumentSearch workspaceId="w1" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  searchWorkspaceDocuments.mockReset();
});

describe("DocumentSearch", () => {
  it("asks for a query before calling the API", async () => {
    const user = userEvent.setup();
    renderSearch();

    await user.click(screen.getByRole("button", { name: "Найти" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Введите запрос");
    expect(searchWorkspaceDocuments).not.toHaveBeenCalled();
  });

  it("shows a hit after a valid query", async () => {
    const user = userEvent.setup();
    searchWorkspaceDocuments.mockResolvedValue({
      items: [
        {
          documentId: "d1",
          documentVersionId: "v1",
          title: "Договор аренды",
          snippet: "Стороны подписали договор",
          rank: 0.2,
          createdAt: "2026-06-03T00:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    renderSearch();

    await user.type(screen.getByLabelText("Поиск документов"), "договор");
    await user.click(screen.getByRole("button", { name: "Найти" }));

    expect(await screen.findByText("Договор аренды")).toBeInTheDocument();
    expect(screen.getByText("Стороны подписали договор")).toBeInTheDocument();
    expect(searchWorkspaceDocuments).toHaveBeenCalledWith("w1", "договор");
  });

  it("shows an empty result", async () => {
    const user = userEvent.setup();
    searchWorkspaceDocuments.mockResolvedValue({ items: [], nextCursor: null });
    renderSearch();

    await user.type(screen.getByLabelText("Поиск документов"), "нет такого");
    await user.click(screen.getByRole("button", { name: "Найти" }));

    expect(await screen.findByText("Документы не найдены")).toBeInTheDocument();
  });

  it("shows a failure without the query text", async () => {
    const user = userEvent.setup();
    searchWorkspaceDocuments.mockRejectedValue(new Error("down"));
    renderSearch();

    await user.type(screen.getByLabelText("Поиск документов"), "договор");
    await user.click(screen.getByRole("button", { name: "Найти" }));

    expect(await screen.findByText("Не удалось выполнить поиск")).toBeInTheDocument();
    expect(screen.queryByText("down")).not.toBeInTheDocument();
  });
});
