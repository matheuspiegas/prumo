import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Collapse } from "@/components/animated-title";
import { api, type KanbanStatus, type Task } from "@/lib/api";
import { cn } from "@/lib/utils";
import { KANBAN_COLUMNS, KanbanColumn } from "./kanban-column";
import { BoardPresence, KanbanLiftedCard } from "./kanban-card";

const SHIFT_MS = 150; // janela após soltar em que o clique sintético é ignorado

type Ids = Record<KanbanStatus, number[]>;
type Origin = { colId: KanbanStatus; index: number };
type DateFilter = "all" | "dated" | "undated";

const STATUSES: KanbanStatus[] = ["todo", "in_progress", "review", "done"];

function statusOf(t: Task): KanbanStatus {
  if (STATUSES.includes(t.kanbanStatus)) return t.kanbanStatus;
  return t.done ? "done" : "todo";
}

function colTitle(id: KanbanStatus): string {
  return KANBAN_COLUMNS.find((c) => c.id === id)?.title ?? id;
}

/** Todas as tarefas da coluna (sem filtro de tag/data), na ordem do servidor. */
function fullInCol(tasks: Task[], colId: KanbanStatus): Task[] {
  return tasks.filter((t) => statusOf(t) === colId);
}

/** Move a tarefa para `colId` na posição `index` (entre todas da coluna destino) no estado local. */
function applyMove(tasks: Task[], id: number, colId: KanbanStatus, index: number): Task[] {
  const target = tasks.find((t) => t.id === id);
  if (!target) return tasks;
  const moved: Task = { ...target, kanbanStatus: colId, done: colId === "done" };
  const rest = tasks.filter((t) => t.id !== id);
  const others = rest.filter((t) => statusOf(t) !== colId);
  const dest = rest.filter((t) => statusOf(t) === colId);
  const at = Math.max(0, Math.min(index, dest.length));
  const updatedDest = [...dest.slice(0, at), moved, ...dest.slice(at)];
  return [...others, ...updatedDest];
}

/** Marca/desmarca concluída no estado local, mantendo `kanbanStatus` sincronizado. */
function applyDone(tasks: Task[], id: number, done: boolean): Task[] {
  return tasks.map((t) => {
    if (t.id !== id) return t;
    const kanbanStatus: KanbanStatus = done ? "done" : t.kanbanStatus === "done" ? "todo" : statusOf(t);
    return { ...t, done, kanbanStatus };
  });
}

/** Prefere o cartão sob o ponteiro; senão a coluna. Teclado (sem ponteiro) usa cantos. */
const collision: CollisionDetection = (args) => {
  if (!args.pointerCoordinates) return closestCorners(args);
  const hits = pointerWithin(args);
  const items = hits.filter((h) => !String(h.id).startsWith("col:"));
  return items.length ? items : hits;
};

export function KanbanView({
  today,
  tomorrow,
  refreshKey,
  activeTag,
  onClearTag,
  onOpenTask,
  pushUndo,
}: {
  today: string;
  tomorrow: string;
  refreshKey: number;
  activeTag: string | null;
  onClearTag: () => void;
  onOpenTask: (t: Task) => void;
  pushUndo: (message: string, run: () => Promise<unknown> | void, opts?: { silent?: boolean }) => void;
}) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [dateFilter, setDateFilter] = useState<DateFilter>("all");
  const [live, setLive] = useState<Ids | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [settling, setSettling] = useState(false);

  const liveRef = useRef<Ids | null>(null);
  liveRef.current = live;
  const tasksRef = useRef<Task[]>([]);
  tasksRef.current = tasks;
  const draggingRef = useRef(false);
  const dirtyRef = useRef(false);
  const reqRef = useRef(0);
  const originRef = useRef<Origin | null>(null);
  const lastDrop = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    };
  }, []);

  const load = useCallback(async () => {
    if (draggingRef.current) {
      dirtyRef.current = true;
      return;
    }
    const n = ++reqRef.current;
    try {
      const list = await api.listKanban();
      if (n !== reqRef.current) return;
      if (draggingRef.current) {
        dirtyRef.current = true;
        return;
      }
      setTasks(list);
    } catch (e) {
      toast.error(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const flush = () => {
    if (dirtyRef.current) {
      dirtyRef.current = false;
      void load();
    }
  };

  const visibleTasks = useMemo(() => {
    const tag = activeTag?.toLowerCase();
    return tasks.filter((t) => {
      if (tag && !t.tags.some((x) => x.toLowerCase() === tag)) return false;
      if (dateFilter === "dated" && !t.due) return false;
      if (dateFilter === "undated" && !!t.due) return false;
      return true;
    });
  }, [tasks, activeTag, dateFilter]);

  const baseIds = useMemo<Ids>(() => {
    const out: Ids = { todo: [], in_progress: [], review: [], done: [] };
    for (const t of visibleTasks) {
      out[statusOf(t)].push(t.id);
    }
    return out;
  }, [visibleTasks]);

  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const colOf = (ids: Ids, id: number | string): KanbanStatus | undefined =>
    STATUSES.find((k) => ids[k].includes(Number(id)));

  const overCol = (over: DragOverEvent["over"]): KanbanStatus | undefined => {
    if (!over) return undefined;
    const d = over.data.current as { type?: string; colId?: KanbanStatus; sortable?: { containerId: KanbanStatus } } | undefined;
    return d?.type === "column" ? d.colId : d?.sortable?.containerId;
  };

  const onDragStart = (e: DragStartEvent) => {
    const list = tasksRef.current;
    const id = Number(e.active.id);
    const from = colOf(baseIds, id);
    if (!from) return;
    draggingRef.current = true;
    originRef.current = { colId: from, index: fullInCol(list, from).findIndex((t) => t.id === id) };
    setActiveId(id);
    setLive(baseIds);
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    const to = overCol(over);
    if (!over || !to) return;
    setLive((prev) => {
      if (!prev) return prev;
      const id = Number(active.id);
      const fromCol = colOf(prev, id);
      if (!fromCol || fromCol === to) return prev;
      const dest = prev[to] ?? [];
      const overIdx = dest.indexOf(Number(over.id));
      const translated = active.rect.current.translated;
      const below = !!translated && translated.top > over.rect.top + over.rect.height / 2;
      const idx = overIdx < 0 ? dest.length : overIdx + (below ? 1 : 0);
      return {
        ...prev,
        [fromCol]: prev[fromCol].filter((x) => x !== id),
        [to]: [...dest.slice(0, idx), id, ...dest.slice(idx)],
      };
    });
  };

  const finish = useCallback(() => {
    draggingRef.current = false;
    lastDrop.current = Date.now();
    originRef.current = null;
    setActiveId(null);
    setLive(null);
    // Mantém `presence` desligado durante a animação de pouso do DragOverlay (180 ms).
    setSettling(true);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettling(false), 220);
  }, []);

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const ids = liveRef.current;
    const origin = originRef.current;
    const all = tasksRef.current;
    const id = Number(active.id);
    const toCol = ids && colOf(ids, id);
    if (!ids || !origin || !over || !toCol) {
      finish();
      flush();
      return;
    }

    let list = ids[toCol];
    const overIdx = list.indexOf(Number(over.id));
    const cur = list.indexOf(id);
    if (overCol(over) === toCol && overIdx >= 0 && cur >= 0 && overIdx !== cur) {
      list = arrayMove(list, cur, overIdx);
    }

    // Índice entre TODAS as tarefas da coluna destino (sem a própria tarefa).
    const full = fullInCol(all, toCol).filter((t) => t.id !== id);
    const next = list[list.indexOf(id) + 1];
    const found = next === undefined ? -1 : full.findIndex((t) => t.id === next);
    const index = found < 0 ? full.length : found;
    const changedCol = toCol !== origin.colId;

    if (!changedCol && index === origin.index) {
      finish();
      flush();
      return;
    }

    setTasks(applyMove(all, id, toCol, index));
    finish();
    api
      .moveKanban(id, toCol, index)
      .catch((e) => {
        toast.error(String(e));
        dirtyRef.current = false;
        void load();
      });

    if (changedCol) {
      pushUndo(
        `Movida para ${colTitle(toCol)}`,
        () => api.moveKanban(id, origin.colId, origin.index),
        { silent: true },
      );
    }
  };

  const onDragCancel = () => {
    finish();
    flush();
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Tarefa ${byId.get(Number(active.id))?.title ?? ""} levantada.`,
    onDragOver: ({ over }) => {
      const c = overCol(over);
      return c ? `Sobre ${colTitle(c)}.` : undefined;
    },
    onDragEnd: ({ over }) => {
      const c = overCol(over);
      return c ? `Tarefa solta em ${colTitle(c)}.` : "Tarefa devolvida ao lugar original.";
    },
    onDragCancel: () => "Movimento cancelado.",
  };

  const canOpen = useCallback(() => Date.now() - lastDrop.current > SHIFT_MS, []);

  const toggle = useCallback(
    (t: Task, done: boolean) => {
      if (done) pushUndo("Tarefa concluída", () => api.setDone(t.id, false));
      setTasks((cur) => applyDone(cur, t.id, done));
      api
        .setDone(t.id, done)
        .catch((e) => {
          toast.error(String(e));
          void load();
        });
    },
    [pushUndo, load],
  );

  const add = useCallback(
    async (title: string, status: KanbanStatus) => {
      try {
        const id = await api.addKanbanTask(title, "", null, status);
        if (activeTag) await api.setTags(id, [activeTag]);
      } catch (e) {
        toast.error(String(e));
      }
      void load();
    },
    [activeTag, load],
  );

  const activeTask = activeId !== null ? byId.get(activeId) : undefined;
  const ids = live ?? baseIds;
  const activeCol = activeId !== null && live ? colOf(live, activeId) : undefined;
  const presence = activeId === null && !settling;

  const tasksByCol = useMemo(() => {
    const map = {} as Record<KanbanStatus, Task[]>;
    for (const st of STATUSES) {
      map[st] = (ids[st] ?? []).map((id) => byId.get(id)).filter((t): t is Task => !!t);
    }
    return map;
  }, [ids, byId]);

  return (
    <div className="flex h-full flex-col gap-4 px-6 pt-8">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Kanban</h1>
          <Collapse show={!!activeTag}>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={onClearTag}
              className="mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted"
            >
              Filtrando por #{activeTag} <X className="size-3" />
            </motion.button>
          </Collapse>
        </div>

        <div className="inline-flex items-center rounded-lg border bg-muted/40 p-0.5 text-xs" role="group" aria-label="Filtro por data">
          {(
            [
              { id: "all", label: "Todas" },
              { id: "dated", label: "Com data" },
              { id: "undated", label: "Sem data" },
            ] as const
          ).map((opt) => {
            const active = dateFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDateFilter(opt.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 font-medium transition-colors",
                  active ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </header>

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        measuring={{ droppable: { strategy: MeasuringStrategy.WhileDragging } }}
        autoScroll={{ threshold: { x: 0.12, y: 0.15 }, acceleration: 12 }}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "Para mover a tarefa, pressione Espaço, use as setas para escolher a coluna ou a posição e pressione Espaço ou Enter para soltar. Esc cancela.",
          },
        }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <BoardPresence.Provider value={presence}>
        <div data-dragging={activeId !== null} className="group/board flex min-h-0 flex-1 gap-3 overflow-x-auto pb-4">
          {KANBAN_COLUMNS.map((col, i) => (
            <KanbanColumn
              key={col.id}
              col={col}
              index={i}
              tasks={tasksByCol[col.id]}
              today={today}
              tomorrow={tomorrow}
              dragging={activeId !== null}
              target={activeCol === col.id}
              canOpen={canOpen}
              onOpen={onOpenTask}
              onToggle={toggle}
              onAdd={add}
            />
          ))}
        </div>
        </BoardPresence.Provider>

        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
          {activeTask ? <KanbanLiftedCard task={activeTask} today={today} tomorrow={tomorrow} /> : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
