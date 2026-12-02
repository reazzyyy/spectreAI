"use client";

import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { workspacesListQueryOptions } from "@/entities/workspace";
import { ProjectDocumentLibrary } from "@/features/document-library";
import { flattenListPages, isApiError } from "@/shared/api";
import { Button, Page, PageHead, Select } from "@/shared/ui";
import styles from "./document-list.module.scss";

/**
 * Sidebar «Документы»: choose a project, then the same library as the project tab.
 */
export function DocumentList() {
  const workspacesQuery = useInfiniteQuery(workspacesListQueryOptions);
  const workspaces = flattenListPages(workspacesQuery.data);
  const [workspaceId, setWorkspaceId] = useState<string>("");

  const effectiveWorkspaceId =
    workspaceId && workspaces.some((ws) => ws.id === workspaceId)
      ? workspaceId
      : (workspaces[0]?.id ?? "");
  const workspace = workspaces.find((item) => item.id === effectiveWorkspaceId);

  return (
    <Page>
      <PageHead
        title="Документы"
        description="Библиотека файлов выбранного проекта."
      />

      <div className={styles.toolbar}>
        <Select
          id="document-list-workspace"
          label="Проект"
          className={styles.workspaceSelect}
          value={effectiveWorkspaceId}
          disabled={workspacesQuery.isPending || workspaces.length === 0}
          onChange={(event) => setWorkspaceId(event.target.value)}
        >
          {workspaces.length === 0 ? (
            <option value="">Нет доступных проектов</option>
          ) : null}
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </Select>
        {workspacesQuery.hasNextPage ? (
          <Button
            type="button"
            variant="secondary"
            disabled={workspacesQuery.isFetchingNextPage}
            onClick={() => void workspacesQuery.fetchNextPage()}
          >
            {workspacesQuery.isFetchingNextPage ? "Загрузка…" : "Показать ещё"}
          </Button>
        ) : null}
      </div>

      {workspacesQuery.isPending ? (
        <p className={styles.status} role="status">
          Загрузка проектов…
        </p>
      ) : null}
      {workspacesQuery.isError ? (
        <p className={styles.error} role="alert">
          {isApiError(workspacesQuery.error) && workspacesQuery.error.status === 401
            ? "Сессия истекла. Войдите снова."
            : "Не удалось загрузить проекты."}
        </p>
      ) : null}
      {!workspacesQuery.isPending && workspaces.length === 0 ? (
        <div className={styles.empty}>Сначала создайте проект на странице «Проекты».</div>
      ) : null}

      {workspace ? (
        <ProjectDocumentLibrary
          key={workspace.id}
          workspaceId={workspace.id}
          workspaceName={workspace.name}
          readOnly={workspace.status !== "ACTIVE"}
        />
      ) : null}
    </Page>
  );
}
