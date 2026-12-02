import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  infiniteQueryOptions,
  queryOptions,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/entities/document";
import { ProjectDocumentLibrary } from "./project-document-library";

const listPage = vi.hoisted(() => vi.fn());
const fetchDocumentBlob = vi.hoisted(() =>
  vi.fn(async () => new Blob(["text"], { type: "text/plain" })),
);

const document: Document = {
  id: "doc-1",
  organizationId: "org",
  workspaceId: "ws-1",
  title: "Договор поставки",
  status: "ready",
  originalFileName: "supply.txt",
  mimeType: "text/plain",
  byteSize: 2048,
  checksumSha256: "abc",
  uploadedByUserId: "user-1",
  createdAt: "2026-10-27T09:00:00.000Z",
  updatedAt: "2026-10-27T09:00:00.000Z",
};

vi.mock("@/entities/document", async () => {
  const actual = await vi.importActual<typeof import("@/entities/document")>(
    "@/entities/document",
  );
  return {
    ...actual,
    fetchDocumentBlob,
    workspaceDocumentsInfiniteOptions: (workspaceId: string) =>
      infiniteQueryOptions({
        queryKey: ["documents", "workspace", workspaceId, "pages"],
        initialPageParam: null as string | null,
        getNextPageParam: () => undefined,
        queryFn: () => listPage(),
      }),
    workspaceSearchQueryOptions: () =>
      infiniteQueryOptions({
        queryKey: ["documents", "search", "off"],
        initialPageParam: null as string | null,
        enabled: false,
        getNextPageParam: () => undefined,
        queryFn: async () => ({ items: [], nextCursor: null }),
      }),
    documentQueryOptions: (documentId: string) =>
      queryOptions({
        queryKey: ["documents", "one", documentId],
        queryFn: async () => document,
      }),
  };
});

vi.mock("@/entities/session", () => ({
  sessionMeQueryOptions: queryOptions({
    queryKey: ["session", "me"],
    queryFn: async () => ({
      user: { id: "user-1", email: "owner@localhost.ru" },
      organization: { id: "org", name: "Org", role: "owner" },
    }),
  }),
}));

function renderLibrary() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProjectDocumentLibrary workspaceId="ws-1" workspaceName="Дело А" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  listPage.mockReset();
  fetchDocumentBlob.mockClear();
});

describe("ProjectDocumentLibrary", () => {
  it("opens a document from the table and keeps chat attachment unavailable", async () => {
    listPage.mockResolvedValue({ items: [document], nextCursor: null });
    const user = userEvent.setup();
    renderLibrary();

    expect(await screen.findByRole("button", { name: /Договор поставки/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Договор поставки/ })).toHaveTextContent("Вы");

    await user.click(screen.getByRole("button", { name: /Договор поставки/ }));

    expect(await screen.findByRole("button", { name: "Скачать" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Обсудить в чате" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "Анализ рисков" })).toBeDisabled();
  });

  it("shows the empty library and rejects a file type the product does not accept", async () => {
    listPage.mockResolvedValue({ items: [], nextCursor: null });
    const user = userEvent.setup();
    renderLibrary();

    expect(await screen.findByText("В проекте пока нет документов")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Добавить документы" })[0]!);

    const input = screen.getByLabelText("Файлы");
    fireEvent.change(input, {
      target: {
        files: [new File(["x"], "payload.exe", { type: "application/octet-stream" })],
      },
    });

    expect(screen.getByText("Допустимы только PDF, DOCX и TXT")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Добавить$/ })).toBeDisabled();
  });
});
