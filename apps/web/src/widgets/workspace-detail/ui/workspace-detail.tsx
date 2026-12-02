"use client";

import { useState } from "react";
import Link from "next/link";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { conversationListQueryOptions } from "@/entities/conversation";
import { workspaceDocumentsInfiniteOptions } from "@/entities/document";
import { workspaceDetailQueryOptions } from "@/entities/workspace";
import { ProjectDocumentLibrary } from "@/features/document-library";
import { EditWorkspaceForm } from "@/features/edit-workspace";
import { WorkspaceMembersPanel } from "@/features/manage-workspace-members";
import { WorkspaceMattersPanel } from "@/features/manage-workspace-matters";
import { flattenListPages, isApiError, loadedCountLabel } from "@/shared/api";
import { Button, StateCard } from "@/shared/ui";
import { ChatWorkspace } from "./chat-workspace";
import {
  ProjectBar,
  type ProjectBarPanel,
  type ProjectTabId,
} from "./project-bar";
import styles from "./workspace-detail.module.scss";

export interface WorkspaceDetailProps {
  workspaceId: string;
}

/**
 * Workspace screen: full-width sticky ProjectBar + centered body (Make).
 * Чаты — Phase 5 UI (`ChatWorkspace`); Access keeps ProjectBar visible.
 */
export function WorkspaceDetail({ workspaceId }: WorkspaceDetailProps) {
  const [tab, setTab] = useState<ProjectTabId>("chats");
  const [panel, setPanel] = useState<ProjectBarPanel>("tab");
  /** Bumps when ProjectBar «Чаты» is activated → ChatWorkspace returns to list. */
  const [chatsListEpoch, setChatsListEpoch] = useState(0);
  const { data, error, isPending, isError } = useQuery(
    workspaceDetailQueryOptions(workspaceId),
  );
  const conversationsQuery = useInfiniteQuery(
    conversationListQueryOptions(workspaceId),
  );
  const documentsQuery = useInfiniteQuery(
    workspaceDocumentsInfiniteOptions(workspaceId),
  );
  const chatCount = loadedCountLabel(
    flattenListPages(conversationsQuery.data).length,
    conversationsQuery.hasNextPage,
  );
  const documentCount = loadedCountLabel(
    flattenListPages(documentsQuery.data).length,
    documentsQuery.hasNextPage,
  );

  if (isPending) {
    return (
      <div className={styles.body}>
        <p className={styles.status} role="status">
          Загрузка проекта…
        </p>
      </div>
    );
  }

  if (isError || !data) {
    const notFound =
      isApiError(error) && (error.status === 404 || error.code === "NOT_FOUND");
    return (
      <div className={styles.center}>
        <StateCard
          icon="lock"
          title={
            notFound ? "Проект недоступен" : "Не удалось загрузить проект"
          }
          text={
            notFound
              ? "Проекта нет или у вас нет к нему доступа. Проверьте ссылку или найдите проект через поиск."
              : isApiError(error) && error.status === 401
                ? "Сессия истекла. Войдите снова."
                : "Проверьте соединение и повторите попытку."
          }
        >
          <Link href="/projects">
            <Button type="button" variant="secondary">
              Все проекты
            </Button>
          </Link>
        </StateCard>
      </div>
    );
  }

  const bodyClass =
    panel === "access"
      ? styles.bodyMembers
      : panel === "tab" && tab === "chats"
        ? styles.bodyNarrow
        : styles.body;

  return (
    <div className={styles.screen}>
      <ProjectBar
        workspace={data}
        activeTab={tab}
        panel={panel}
        onTabChange={(next) => {
          setTab(next);
          setPanel("tab");
          if (next === "chats") {
            setChatsListEpoch((epoch) => epoch + 1);
          }
        }}
        onOpenAccess={() => setPanel("access")}
        onAction={(action) => {
          if (action === "rename") setPanel("settings");
        }}
        tabCounts={{ chats: chatCount, docs: documentCount }}
      />

      <div className={bodyClass}>
        {panel === "tab" && tab === "chats" ? (
          <ChatWorkspace
            workspaceId={workspaceId}
            listEpoch={chatsListEpoch}
          />
        ) : null}

        {panel === "tab" && tab === "docs" ? (
          <ProjectDocumentLibrary
            key={workspaceId}
            workspaceId={workspaceId}
            workspaceName={data.name}
            readOnly={data.status !== "ACTIVE"}
          />
        ) : null}

        {panel === "access" ? (
          <WorkspaceMembersPanel
            workspaceId={workspaceId}
            workspaceName={data.name}
            visibility={data.visibility}
            ownerUserId={data.ownerUserId}
            onBack={() => setPanel("tab")}
          />
        ) : null}

        {panel === "settings" ? (
          <>
            <div className={styles.pageHead}>
              <h2 className={styles.pageTitle}>Параметры проекта</h2>
              <p className={styles.pageLead}>
                Название, описание, клиент и связанные юридические дела.
              </p>
            </div>
            {data.description ? (
              <p className={styles.description}>{data.description}</p>
            ) : null}
            <EditWorkspaceForm workspace={data} />
            <div className={styles.mattersBlock}>
              <WorkspaceMattersPanel workspaceId={workspaceId} />
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
