"use client";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import {
  workspaceSearchQueryOptions,
  type DocumentSearchHit,
} from "@/entities/document";
import { flattenListPages, isApiError } from "@/shared/api";
import { Button, SearchField, StateCard } from "@/shared/ui";
import {
  documentSearchSchema,
  type DocumentSearchFormValues,
} from "../model/document-search-schema";
import styles from "./document-search.module.scss";

export interface DocumentSearchProps {
  workspaceId: string;
}

const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" });

/**
 * Workspace full-text search (Make library-search).
 * The query stays in this form. It is not written into the page address.
 */
export function DocumentSearch({ workspaceId }: DocumentSearchProps) {
  const [submitted, setSubmitted] = useState("");
  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<DocumentSearchFormValues>({
    resolver: zodResolver(documentSearchSchema),
    defaultValues: { q: "" },
  });
  const searchQuery = useInfiniteQuery(
    workspaceSearchQueryOptions(workspaceId, submitted),
  );
  const hits = flattenListPages(searchQuery.data);

  function onSubmit(values: DocumentSearchFormValues) {
    setSubmitted(values.q.trim());
  }

  return (
    <div className={styles.root}>
      <form className={styles.form} onSubmit={handleSubmit(onSubmit)}>
        <Controller
          name="q"
          control={control}
          render={({ field }) => (
            <SearchField
              className={styles.field}
              aria-label="Поиск документов"
              placeholder="Название или текст документа"
              name={field.name}
              value={field.value}
              onBlur={field.onBlur}
              onChange={field.onChange}
            />
          )}
        />
        <Button type="submit" variant="secondary">
          Найти
        </Button>
        {errors.q?.message ? (
          <p className={styles.error} role="alert">
            {errors.q.message}
          </p>
        ) : null}
      </form>

      {submitted && searchQuery.isPending ? (
        <p className={styles.status} role="status">
          Поиск…
        </p>
      ) : null}

      {submitted && searchQuery.isError ? (
        <StateCard
          icon="search"
          tone="danger"
          title="Не удалось выполнить поиск"
          text={searchErrorText(searchQuery.error)}
        />
      ) : null}

      {submitted && searchQuery.isSuccess && hits.length === 0 ? (
        <StateCard
          icon="search"
          title="Документы не найдены"
          text="Измените запрос. Поиск видит текст только после обработки документа."
        />
      ) : null}

      {hits.length > 0 ? (
        <ul className={styles.list}>
          {hits.map((hit) => (
            <SearchHitRow key={`${hit.documentId}:${hit.documentVersionId}`} hit={hit} />
          ))}
        </ul>
      ) : null}

      {searchQuery.hasNextPage ? (
        <Button
          type="button"
          variant="secondary"
          disabled={searchQuery.isFetchingNextPage}
          onClick={() => void searchQuery.fetchNextPage()}
        >
          {searchQuery.isFetchingNextPage ? "Загрузка…" : "Показать ещё"}
        </Button>
      ) : null}
    </div>
  );
}

function SearchHitRow({ hit }: { hit: DocumentSearchHit }) {
  const when = dateFormat.format(new Date(hit.createdAt));
  return (
    <li className={styles.item}>
      <p className={styles.title}>{hit.title}</p>
      <p className={styles.snippet}>{hit.snippet}</p>
      <p className={styles.meta}>{when}</p>
    </li>
  );
}

function searchErrorText(error: unknown): string {
  if (isApiError(error) && error.status === 401) {
    return "Сессия истекла. Войдите снова.";
  }
  if (isApiError(error) && error.status === 404) {
    return "Проекта нет или у вас нет к нему доступа.";
  }
  return "Проверьте соединение и повторите попытку.";
}
