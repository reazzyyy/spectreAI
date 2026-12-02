"use client";

import { useRef, useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DOCUMENT_UPLOAD_MAX_FILES,
  documentFileExtension,
  documentUploadIssue,
  uploadWorkspaceDocuments,
  workspaceDocumentsQueryKey,
} from "@/entities/document";
import { isApiError } from "@/shared/api";
import { Button, Dialog, Icon, IconButton } from "@/shared/ui";
import { formatByteSize } from "../model/filter-documents";
import styles from "./upload-documents-dialog.module.scss";

type DuplicateChoice = "skip" | "add";

interface PendingUpload {
  file: File;
  duplicate: DuplicateChoice;
}

export interface UploadDocumentsDialogProps {
  workspaceId: string;
  workspaceName: string;
  existingFileNames: readonly string[];
  open: boolean;
  onClose: () => void;
}

function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Make upload dialog wired to the real multipart API.
 * Duplicate "new version" is not a server operation, so that choice stays disabled.
 * There is no sample file and no fake processing outcome.
 */
export function UploadDocumentsDialog({
  workspaceId,
  workspaceName,
  existingFileNames,
  open,
  onClose,
}: UploadDocumentsDialogProps) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const existing = new Set(existingFileNames.map(nameKey));

  const mutation = useMutation({
    mutationFn: (files: File[]) => uploadWorkspaceDocuments(workspaceId, files),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: workspaceDocumentsQueryKey(workspaceId),
      });
      setPending([]);
      setFormError(null);
      onClose();
    },
  });

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list);
    if (incoming.length === 0) return;
    setFormError(null);
    setPending((current) => {
      const next = [...current];
      for (const file of incoming) {
        if (next.length >= DOCUMENT_UPLOAD_MAX_FILES) break;
        const key = nameKey(file.name);
        const duplicate =
          existing.has(key) ||
          next.some((item) => nameKey(item.file.name) === key);
        next.push({ file, duplicate: duplicate ? "skip" : "add" });
      }
      return next;
    });
  }

  function onDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (event.dataTransfer.files.length > 0) {
      addFiles(event.dataTransfer.files);
    }
  }

  const issues = pending.map((item) => documentUploadIssue(item.file));
  const toUpload = pending.filter(
    (item, index) => issues[index] === null && item.duplicate === "add",
  );
  const blocked = issues.some((issue) => issue !== null);

  async function submit() {
    setFormError(null);
    if (pending.length > DOCUMENT_UPLOAD_MAX_FILES) {
      setFormError(`Не больше ${DOCUMENT_UPLOAD_MAX_FILES} файлов за раз`);
      return;
    }
    if (blocked || toUpload.length === 0) return;
    try {
      await mutation.mutateAsync(toUpload.map((item) => item.file));
    } catch (error) {
      if (isApiError(error) && (error.status === 413 || error.code === "PAYLOAD_TOO_LARGE")) {
        setFormError("Файл больше допустимого размера.");
        return;
      }
      if (isApiError(error) && error.status === 422) {
        setFormError("Сервер отклонил файл. Допустимы PDF, DOCX и TXT до 25 МБ.");
        return;
      }
      if (isApiError(error) && error.status === 404) {
        setFormError("Нет права добавлять документы в этот проект.");
        return;
      }
      setFormError("Не удалось загрузить файлы.");
    }
  }

  return (
    <Dialog
      title="Добавить документы"
      open={open}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
      className={styles.dialog}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={mutation.isPending}
            onClick={onClose}
          >
            Отмена
          </Button>
          <Button
            type="button"
            disabled={mutation.isPending || blocked || toUpload.length === 0}
            onClick={() => void submit()}
          >
            {mutation.isPending
              ? "Загрузка…"
              : `Добавить${toUpload.length > 0 ? ` ${toUpload.length}` : ""}`}
          </Button>
        </>
      }
    >
      <p className={styles.lead}>{workspaceName}</p>
      <button
        type="button"
        className={styles.zone}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => event.preventDefault()}
        onDrop={onDrop}
      >
        <Icon name="upload" size={22} />
        <span>Перетащите файлы или выберите на компьютере</span>
        <small>PDF, DOCX, TXT · до 25 МБ · не больше 10 за раз</small>
      </button>
      <input
        ref={inputRef}
        className={styles.fileInput}
        type="file"
        multiple
        accept=".pdf,.docx,.txt,application/pdf,text/plain"
        aria-label="Файлы"
        onChange={(event) => {
          if (event.target.files) addFiles(event.target.files);
          event.target.value = "";
        }}
      />

      {pending.length > 0 ? (
        <ul className={styles.files}>
          {pending.map((item, index) => {
            const issue = issues[index];
            const key = nameKey(item.file.name);
            const namedDuplicate =
              existing.has(key) ||
              pending.some(
                (other, otherIndex) =>
                  otherIndex < index && nameKey(other.file.name) === key,
              );
            return (
              <li key={`${item.file.name}-${item.file.size}-${index}`} className={styles.file}>
                <div className={styles.fileMain}>
                  <strong>{item.file.name}</strong>
                  <span>
                    {documentFileExtension(item.file.name).replace(".", "").toUpperCase() ||
                      "ФАЙЛ"}
                    {" · "}
                    {formatByteSize(item.file.size)}
                  </span>
                  {issue ? <span className={styles.issue}>{issue}</span> : null}
                </div>
                {namedDuplicate ? (
                  <select
                    aria-label={`Дубликат ${item.file.name}`}
                    value={item.duplicate}
                    onChange={(event) => {
                      const value = event.target.value === "add" ? "add" : "skip";
                      setPending((current) =>
                        current.map((row, rowIndex) =>
                          rowIndex === index ? { ...row, duplicate: value } : row,
                        ),
                      );
                    }}
                  >
                    <option value="skip">Пропустить</option>
                    <option value="add">Добавить отдельно</option>
                    <option value="version" disabled>
                      Новая версия — следующий срез
                    </option>
                  </select>
                ) : null}
                <IconButton
                  icon="close"
                  label={`Убрать ${item.file.name}`}
                  onClick={() =>
                    setPending((current) => current.filter((_, rowIndex) => rowIndex !== index))
                  }
                />
              </li>
            );
          })}
        </ul>
      ) : null}

      {formError ? (
        <p className={styles.issue} role="alert">
          {formError}
        </p>
      ) : null}
    </Dialog>
  );
}
