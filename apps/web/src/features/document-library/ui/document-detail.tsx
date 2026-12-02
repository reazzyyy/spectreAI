"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  documentQueryOptions,
  fetchDocumentBlob,
  type Document,
} from "@/entities/document";
import { isApiError } from "@/shared/api";
import { statusLabel } from "@/shared/lib";
import { Badge, Button, Icon, PageHead, StateCard } from "@/shared/ui";
import type { BadgeTone } from "@/shared/ui";
import {
  documentAuthorLabel,
  formatByteSize,
  formatDocumentDate,
} from "../model/filter-documents";
import styles from "./document-detail.module.scss";

const PREVIEW_TEXT_LIMIT = 200_000;

type TextPreview = { kind: "text"; text: string; truncated: boolean };
type PdfPreview = { kind: "pdf"; blob: Blob };
type PreviewData = TextPreview | PdfPreview;

function PdfFrame({ blob, title }: { blob: Blob; title: string }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <iframe className={styles.frame} title={title} src={url} />;
}

export interface DocumentDetailProps {
  documentId: string;
  readOnly: boolean;
  currentUserId: string | null;
  onBack: () => void;
  onAddDocuments: () => void;
}

function statusTone(status: string): BadgeTone {
  if (status === "ready") return "success";
  if (status === "processing_failed") return "danger";
  if (status === "uploading" || status === "uploaded" || status === "processing") {
    return "warning";
  }
  return "neutral";
}

function previewKind(document: Document): "pdf" | "text" | "none" {
  if (document.status !== "ready") return "none";
  const name = document.originalFileName.toLowerCase();
  if (document.mimeType === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (document.mimeType.startsWith("text/") || name.endsWith(".txt")) return "text";
  return "none";
}

/**
 * Document card in the Make analysis chrome.
 * Download and original preview use the file API.
 * Risk analysis, rename, delete and chat-with-document stay unavailable.
 */
export function DocumentDetail({
  documentId,
  readOnly,
  currentUserId,
  onBack,
  onAddDocuments,
}: DocumentDetailProps) {
  const query = useQuery(documentQueryOptions(documentId));
  const document = query.data;
  const kind = document ? previewKind(document) : "none";
  const previewId = document && kind !== "none" ? document.id : "";
  const previewQuery = useQuery({
    queryKey: ["documents", "preview", previewId, kind] as const,
    enabled: previewId.length > 0,
    queryFn: async (): Promise<PreviewData> => {
      const blob = await fetchDocumentBlob(previewId);
      if (kind === "pdf") return { kind: "pdf", blob };
      const text = await blob.text();
      return {
        kind: "text",
        text: text.slice(0, PREVIEW_TEXT_LIMIT),
        truncated: text.length > PREVIEW_TEXT_LIMIT,
      };
    },
  });
  const [downloadError, setDownloadError] = useState<string | null>(null);

  async function download(file: Document) {
    setDownloadError(null);
    try {
      const blob = await fetchDocumentBlob(file.id);
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = file.originalFileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setDownloadError("Не удалось скачать файл.");
    }
  }

  if (query.isPending) {
    return (
      <p className={styles.status} role="status">
        Загрузка документа…
      </p>
    );
  }

  if (query.isError || !document) {
    const missing = isApiError(query.error) && query.error.status === 404;
    return (
      <StateCard
        icon="lock"
        title={missing ? "Документ недоступен" : "Не удалось открыть документ"}
        text={
          missing
            ? "Файла нет или у вас нет к нему доступа."
            : "Проверьте соединение и вернитесь к списку."
        }
      >
        <Button type="button" variant="secondary" onClick={onBack}>
          К документам
        </Button>
      </StateCard>
    );
  }

  const processing = document.status === "uploading" || document.status === "uploaded" || document.status === "processing";
  const failed = document.status === "processing_failed";

  return (
    <article>
      <button type="button" className={styles.back} onClick={onBack}>
        <Icon name="arrow" size={14} />
        Документы проекта
      </button>
      <PageHead
        compact
        eyebrow="Оригинал документа"
        title={document.title}
        description={`${document.originalFileName} · ${formatByteSize(document.byteSize)} · ${formatDocumentDate(document.createdAt)}`}
        actions={<Badge tone={statusTone(document.status)}>{statusLabel(document.status)}</Badge>}
      />

      <div className={styles.actionBar}>
        <div className={styles.tabs} role="tablist" aria-label="Режим документа">
          <button type="button" className={styles.tabActive} role="tab" aria-selected="true">
            Просмотр
          </button>
          <button
            type="button"
            className={styles.tab}
            role="tab"
            aria-selected="false"
            disabled
            title="Анализ рисков — следующий срез"
          >
            Анализ рисков
          </button>
        </div>
        <div className={styles.actions}>
          <Button type="button" icon="file" onClick={() => void download(document)}>
            Скачать
          </Button>
          <Button
            type="button"
            variant="secondary"
            icon="chat"
            disabled
            title="Документы в контекст чата — следующий срез"
          >
            Обсудить в чате
          </Button>
          <Button type="button" variant="secondary" icon="edit" disabled title="Переименование — следующий срез">
            Переименовать
          </Button>
          <Button type="button" variant="secondary" disabled title="Удаление документа — следующий срез">
            Удалить
          </Button>
        </div>
      </div>
      {downloadError ? (
        <p className={styles.error} role="alert">
          {downloadError}
        </p>
      ) : null}

      {processing ? (
        <div className={styles.processing} role="status">
          <Icon name="layers" size={24} />
          <h2>Подготавливаем документ</h2>
          <p>Файл уже в проекте. Текст для поиска появится после обработки.</p>
          <Button type="button" variant="secondary" onClick={onBack}>
            Вернуться к документам
          </Button>
        </div>
      ) : null}

      {failed ? (
        <StateCard
          icon="warning"
          tone="danger"
          title="Не удалось обработать документ"
          text="Файл остался в проекте. Его можно скачать. Повтор обработки — следующий срез."
        >
          <Button type="button" variant="secondary" disabled={readOnly} onClick={onAddDocuments}>
            Добавить документ
          </Button>
        </StateCard>
      ) : null}

      {!processing && !failed ? (
        <div className={styles.layout}>
          <div>
            <div className={styles.previewToolbar}>
              <span>
                <Icon name="file" size={15} />
                {kind === "pdf" ? "Оригинал PDF" : kind === "text" ? "Текст файла" : "Файл"}
              </span>
              <label>
                Версия{" "}
                <select aria-label="Версия документа" disabled defaultValue="1">
                  <option value="1">1 · текущая</option>
                </select>
              </label>
            </div>
            {kind === "none" ? (
              <StateCard
                icon="file"
                title="Просмотр в браузере — следующий срез"
                text="DOCX можно скачать. Текст и PDF открываются здесь, когда обработка завершена."
              />
            ) : null}
            {previewQuery.isPending && kind !== "none" ? (
              <p className={styles.status} role="status">
                Загрузка просмотра…
              </p>
            ) : null}
            {previewQuery.isError ? (
              <StateCard
                icon="warning"
                title="Не удалось показать файл"
                text="Оригинал можно скачать."
              />
            ) : null}
            {previewQuery.data?.kind === "text" ? (
              <article className={styles.paper}>
                <pre>{previewQuery.data.text}</pre>
                {previewQuery.data.truncated ? (
                  <p className={styles.note}>Показана только первая часть. Полный файл — в скачивании.</p>
                ) : null}
              </article>
            ) : null}
            {previewQuery.data?.kind === "pdf" ? (
              <PdfFrame blob={previewQuery.data.blob} title={document.title} />
            ) : null}
          </div>
          <aside className={styles.side}>
            <p className={styles.sideEyebrow}>О документе</p>
            <h2>Текущий файл</h2>
            <dl>
              <div>
                <dt>Добавил</dt>
                <dd>{documentAuthorLabel(document.uploadedByUserId, currentUserId)}</dd>
              </div>
              <div>
                <dt>Добавлен</dt>
                <dd>{formatDocumentDate(document.createdAt)}</dd>
              </div>
              <div>
                <dt>Доступ</dt>
                <dd>Участники проекта</dd>
              </div>
              <div>
                <dt>Статус</dt>
                <dd>{statusLabel(document.status)}</dd>
              </div>
            </dl>
            <p className={styles.note}>
              {document.status === "ready"
                ? "Файл обработан. Поиск по тексту появляется после публикации извлечения, отдельно от этого статуса."
                : "Поиск по этому файлу ещё не обещан: статус не «Готов»."}
            </p>
          </aside>
        </div>
      ) : null}
    </article>
  );
}
