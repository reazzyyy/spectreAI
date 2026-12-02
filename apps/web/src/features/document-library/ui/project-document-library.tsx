"use client";

import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  workspaceDocumentsInfiniteOptions,
  workspaceSearchQueryOptions,
} from "@/entities/document";
import { sessionMeQueryOptions } from "@/entities/session";
import { flattenListPages, isApiError, loadedCountLabel } from "@/shared/api";
import { statusLabel } from "@/shared/lib";
import { Badge, Button, Icon, PageHead, Select, StateCard } from "@/shared/ui";
import type { BadgeTone } from "@/shared/ui";
import {
  documentAuthorLabel,
  documentDayKey,
  documentFormat,
  filterDocuments,
  formatByteSize,
  formatDocumentDate,
  type DocumentAuthorFilter,
  type DocumentFormatFilter,
  type DocumentStatusFilter,
} from "../model/filter-documents";
import { DocumentDetail } from "./document-detail";
import { UploadDocumentsDialog } from "./upload-documents-dialog";
import styles from "./project-document-library.module.scss";

export interface ProjectDocumentLibraryProps {
  workspaceId: string;
  workspaceName: string;
  /** Archived or deleting project: upload stays in the layout and is disabled. */
  readOnly?: boolean;
}

function statusTone(status: string): BadgeTone {
  if (status === "ready") return "success";
  if (status === "processing_failed") return "danger";
  if (status === "uploading" || status === "uploaded" || status === "processing") {
    return "warning";
  }
  return "neutral";
}

function formatLabel(format: ReturnType<typeof documentFormat>): string {
  if (format === "other") return "ФАЙЛ";
  return format.toUpperCase();
}

/**
 * Project document library in the Make chrome: summary, filters, table, upload, detail.
 * Full-text search narrows the loaded rows. It does not replace the table.
 */
export function ProjectDocumentLibrary({
  workspaceId,
  workspaceName,
  readOnly = false,
}: ProjectDocumentLibraryProps) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [format, setFormat] = useState<DocumentFormatFilter>("all");
  const [status, setStatus] = useState<DocumentStatusFilter>("all");
  const [author, setAuthor] = useState<DocumentAuthorFilter>("all");
  const [day, setDay] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const documentsQuery = useInfiniteQuery(workspaceDocumentsInfiniteOptions(workspaceId));
  const sessionQuery = useQuery(sessionMeQueryOptions);
  const documents = flattenListPages(documentsQuery.data);
  const currentUserId = sessionQuery.data?.user.id ?? null;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const searchEnabled =
    debouncedQuery.length > 0 &&
    debouncedQuery.length <= 512 &&
    !debouncedQuery.includes("\0");
  const searchQuery = useInfiniteQuery({
    ...workspaceSearchQueryOptions(workspaceId, searchEnabled ? debouncedQuery : ""),
  });
  const textHits = useMemo(
    () =>
      searchEnabled && debouncedQuery === query.trim()
        ? flattenListPages(searchQuery.data)
        : [],
    [searchEnabled, debouncedQuery, query, searchQuery.data],
  );
  const textHitIds = useMemo(
    () => new Set(textHits.map((hit) => hit.documentId)),
    [textHits],
  );

  const visible = filterDocuments(documents, {
    query,
    format,
    status,
    author,
    day,
    textHitIds,
    currentUserId,
  });
  const visibleIds = new Set(visible.map((document) => document.id));
  const extraHits =
    query.trim().length > 0
      ? textHits.filter(
          (hit) =>
            !visibleIds.has(hit.documentId) &&
            !documents.some((document) => document.id === hit.documentId),
        )
      : [];

  const readyCount = documents.filter((document) => document.status === "ready").length;
  const attentionCount = documents.filter((document) => document.status !== "ready").length;
  const days = [...new Set(documents.map((document) => documentDayKey(document.createdAt)).filter(Boolean))];
  const filtersActive =
    query.trim().length > 0 || format !== "all" || status !== "all" || author !== "all" || day !== "";

  function resetFilters() {
    setQuery("");
    setFormat("all");
    setStatus("all");
    setAuthor("all");
    setDay("");
  }

  if (selectedId) {
    return (
      <>
        <DocumentDetail
          documentId={selectedId}
          readOnly={readOnly}
          currentUserId={currentUserId}
          onBack={() => setSelectedId(null)}
          onAddDocuments={() => setUploadOpen(true)}
        />
        <UploadDocumentsDialog
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          existingFileNames={documents.map((document) => document.originalFileName)}
          open={uploadOpen}
          onClose={() => setUploadOpen(false)}
        />
      </>
    );
  }

  return (
    <section aria-label="Документы проекта">
      <PageHead
        compact
        eyebrow="Материалы проекта"
        title="Документы"
        description={`${workspaceName}. Загрузка PDF, DOCX и TXT. Поиск идёт по имени и по уже опубликованному тексту.`}
        actions={
          <Button
            type="button"
            icon="plus"
            disabled={readOnly}
            title={readOnly ? "В этот проект нельзя добавлять файлы" : undefined}
            onClick={() => setUploadOpen(true)}
          >
            Добавить документы
          </Button>
        }
      />

      <div className={styles.summary}>
        <span>
          <strong>
            {loadedCountLabel(documents.length, Boolean(documentsQuery.hasNextPage))}
          </strong>{" "}
          документов
        </span>
        <span>
          <strong>{readyCount}</strong> готовы
        </span>
        <span>
          <strong>{attentionCount}</strong> требуют внимания
        </span>
      </div>

      <div className={styles.toolbar}>
        <label className={styles.search}>
          <Icon name="search" size={16} />
          <input
            value={query}
            placeholder="Название или текст документа"
            aria-label="Название или текст документа"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Select
          aria-label="Формат"
          value={format}
          onChange={(event) => setFormat(event.target.value as DocumentFormatFilter)}
        >
          <option value="all">Все форматы</option>
          <option value="pdf">PDF</option>
          <option value="docx">DOCX</option>
          <option value="txt">TXT</option>
          <option value="other">Другие</option>
        </Select>
        <Select
          aria-label="Статус"
          value={status}
          onChange={(event) => setStatus(event.target.value as DocumentStatusFilter)}
        >
          <option value="all">Все статусы</option>
          <option value="ready">Готовы</option>
          <option value="processing">Обрабатываются</option>
          <option value="error">Ошибка</option>
          <option value="ocr">Нужен OCR</option>
          <option value="partial">Частичный текст</option>
        </Select>
        <Select
          aria-label="Автор"
          value={author}
          onChange={(event) => setAuthor(event.target.value as DocumentAuthorFilter)}
        >
          <option value="all">Все авторы</option>
          <option value="self">Вы</option>
          <option value="other">Участник</option>
        </Select>
        <Select aria-label="Дата" value={day} onChange={(event) => setDay(event.target.value)}>
          <option value="">Все даты</option>
          {days.map((value) => (
            <option key={value} value={value}>
              {formatDocumentDate(`${value}T12:00:00`)}
            </option>
          ))}
        </Select>
      </div>

      {documentsQuery.isPending ? (
        <p className={styles.status} role="status">
          Загрузка документов…
        </p>
      ) : null}
      {documentsQuery.isError ? (
        <p className={styles.error} role="alert">
          {isApiError(documentsQuery.error) && documentsQuery.error.status === 401
            ? "Сессия истекла. Войдите снова."
            : "Не удалось загрузить документы."}
        </p>
      ) : null}
      {searchQuery.isError ? (
        <p className={styles.error} role="alert">
          Поиск по тексту не выполнен. Список отфильтрован по имени файла.
        </p>
      ) : null}
      {query.trim().length > 512 ? (
        <p className={styles.error} role="alert">
          Запрос не длиннее 512 символов.
        </p>
      ) : null}

      {!documentsQuery.isPending && documents.length === 0 ? (
        <StateCard
          icon="file"
          title="В проекте пока нет документов"
          text="Добавьте PDF, DOCX или TXT. После обработки текст можно будет искать."
        >
          <Button type="button" disabled={readOnly} onClick={() => setUploadOpen(true)}>
            Добавить документы
          </Button>
        </StateCard>
      ) : null}

      {documents.length > 0 && visible.length === 0 && extraHits.length === 0 ? (
        <StateCard icon="search" title="Ничего не найдено" text="Измените запрос или сбросьте фильтры.">
          <Button type="button" variant="secondary" onClick={resetFilters}>
            Сбросить фильтры
          </Button>
        </StateCard>
      ) : null}

      {visible.length > 0 || extraHits.length > 0 ? (
        <div className={styles.table}>
          <div className={styles.head}>
            <span>Документ</span>
            <span>Статус</span>
            <span>Автор</span>
            <span />
          </div>
          {visible.map((document) => (
            <button
              key={document.id}
              type="button"
              className={styles.row}
              onClick={() => setSelectedId(document.id)}
            >
              <span className={styles.main}>
                <span className={styles.tile}>
                  <Icon name="file" size={16} />
                  <small>{formatLabel(documentFormat(document.originalFileName))}</small>
                </span>
                <span>
                  <strong>{document.title}</strong>
                  <small>
                    {formatByteSize(document.byteSize)} · {formatDocumentDate(document.createdAt)}
                  </small>
                </span>
              </span>
              <Badge tone={statusTone(document.status)}>{statusLabel(document.status)}</Badge>
              <span className={styles.author}>
                {documentAuthorLabel(document.uploadedByUserId, currentUserId)}
              </span>
              <Icon name="chevron" size={16} />
            </button>
          ))}
          {extraHits.map((hit) => (
            <button
              key={hit.documentId}
              type="button"
              className={styles.row}
              onClick={() => setSelectedId(hit.documentId)}
            >
              <span className={styles.main}>
                <span className={styles.tile}>
                  <Icon name="search" size={16} />
                  <small>ТЕКСТ</small>
                </span>
                <span>
                  <strong>{hit.title}</strong>
                  <small>{hit.snippet}</small>
                </span>
              </span>
              <span className={styles.author}>Из поиска</span>
              <span className={styles.author}>{formatDocumentDate(hit.createdAt)}</span>
              <Icon name="chevron" size={16} />
            </button>
          ))}
        </div>
      ) : null}

      {documentsQuery.hasNextPage ? (
        <Button
          type="button"
          variant="secondary"
          disabled={documentsQuery.isFetchingNextPage}
          onClick={() => void documentsQuery.fetchNextPage()}
        >
          {documentsQuery.isFetchingNextPage ? "Загрузка…" : "Показать ещё"}
        </Button>
      ) : null}
      {searchEnabled && searchQuery.hasNextPage ? (
        <Button
          type="button"
          variant="ghost"
          disabled={searchQuery.isFetchingNextPage}
          onClick={() => void searchQuery.fetchNextPage()}
        >
          Ещё совпадения по тексту
        </Button>
      ) : null}

      <p className={styles.footnote}>
        <Icon name="info" size={14} />
        <span>
          Документ не попадает в чат сам. Контекст ответа собирается отдельно, этот список его не
          меняет.
          {filtersActive ? " Фильтры применяются к уже загруженным страницам." : ""}
        </span>
      </p>

      <UploadDocumentsDialog
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        existingFileNames={documents.map((document) => document.originalFileName)}
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
      />
    </section>
  );
}
