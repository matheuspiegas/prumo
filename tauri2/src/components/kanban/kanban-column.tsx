import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { AnimatePresence, motion } from "motion/react";
import { Plus } from "lucide-react";
import { AnimatedCount } from "@/components/animated-count";
import { Input } from "@/components/ui/input";
import type { KanbanStatus, Task } from "@/lib/api";
import { spring } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { KanbanCard } from "./kanban-card";

export type KanbanColumnDef = {
  id: KanbanStatus;
  title: string;
  dotClass: string;
  borderAccent: string;
};

export const KANBAN_COLUMNS: KanbanColumnDef[] = [
  {
    id: "todo",
    title: "A fazer",
    dotClass: "bg-slate-400 dark:bg-slate-500",
    borderAccent: "border-t-slate-400/70 dark:border-t-slate-500/70",
  },
  {
    id: "in_progress",
    title: "Em andamento",
    dotClass: "bg-amber-500 dark:bg-amber-400",
    borderAccent: "border-t-amber-500/80 dark:border-t-amber-400/80",
  },
  {
    id: "review",
    title: "Em revisão",
    dotClass: "bg-sky-500 dark:bg-sky-400",
    borderAccent: "border-t-sky-500/80 dark:border-t-sky-400/80",
  },
  {
    id: "done",
    title: "Concluído",
    dotClass: "bg-emerald-500 dark:bg-emerald-400",
    borderAccent: "border-t-emerald-500/80 dark:border-t-emerald-400/80",
  },
];

export type KanbanColumnProps = {
  col: KanbanColumnDef;
  index: number;
  tasks: Task[];
  today: string;
  tomorrow: string;
  dragging: boolean;
  presence: boolean;
  target: boolean;
  canOpen: () => boolean;
  onOpen: (t: Task) => void;
  onToggle: (t: Task, done: boolean) => void;
  onAdd: (title: string, status: KanbanStatus) => Promise<void>;
};

export const KanbanColumn = memo(function KanbanColumn({
  col,
  index,
  tasks,
  today,
  tomorrow,
  dragging,
  presence,
  target,
  canOpen,
  onOpen,
  onToggle,
  onAdd,
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `col:${col.id}`,
    data: { type: "column", colId: col.id },
  });
  const [adding, setAdding] = useState(false);
  const highlight = dragging && (target || isOver);
  const empty = tasks.length === 0;

  return (
    <motion.section
      ref={setNodeRef}
      aria-label={col.title}
      data-kanban-col={col.id}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: index * 0.04 }}
      className={cn(
        "flex h-full min-w-[240px] flex-1 flex-col rounded-xl border border-t-2 bg-muted/30 transition-colors duration-100",
        col.borderAccent,
        highlight && "border-primary/60 bg-primary/5 ring-2 ring-primary/30",
      )}
    >
      <header className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", col.dotClass)} />
          <h2 className="truncate text-sm font-semibold">{col.title}</h2>
          <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            <AnimatedCount value={tasks.length} />
          </span>
        </div>
        <motion.button
          type="button"
          whileTap={{ scale: 0.92 }}
          aria-label={`Adicionar tarefa em ${col.title}`}
          title="Adicionar tarefa"
          onClick={() => setAdding(true)}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-4" />
        </motion.button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 pt-1 pb-2 [scrollbar-gutter:stable]">
        <CardList
          colId={col.id}
          tasks={tasks}
          today={today}
          tomorrow={tomorrow}
          dragging={dragging}
          presence={presence}
          canOpen={canOpen}
          onOpen={onOpen}
          onToggle={onToggle}
        />

        <AnimatePresence>
          {empty && (
            <motion.p
              key="vazio"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              className="px-2 py-8 text-center text-xs text-muted-foreground/70"
            >
              {dragging ? "Solte aqui" : "Nenhuma tarefa"}
            </motion.p>
          )}
        </AnimatePresence>
      </div>

      <AddInline open={adding} onClose={() => setAdding(false)} onAdd={(title) => onAdd(title, col.id)} />
    </motion.section>
  );
});

/**
 * Lista ordenável da coluna, memoizada: o `useDroppable` da coluna re-renderiza a cada movimento
 * do ponteiro, mas a lista só precisa refazer o trabalho quando as tarefas/props mudam.
 */
const CardList = memo(function CardList({
  colId,
  tasks,
  today,
  tomorrow,
  dragging,
  presence,
  canOpen,
  onOpen,
  onToggle,
}: {
  colId: KanbanStatus;
  tasks: Task[];
  today: string;
  tomorrow: string;
  dragging: boolean;
  presence: boolean;
  canOpen: () => boolean;
  onOpen: (t: Task) => void;
  onToggle: (t: Task, done: boolean) => void;
}) {
  const itemIds = useMemo(() => tasks.map((t) => t.id), [tasks]);
  return (
    <SortableContext id={colId} items={itemIds} strategy={verticalListSortingStrategy}>
      <AnimatePresence initial={false}>
        {tasks.map((t) => (
          <KanbanCard
            key={t.id}
            task={t}
            colId={colId}
            today={today}
            tomorrow={tomorrow}
            presence={presence}
            draggingBoard={dragging}
            canOpen={canOpen}
            onOpen={onOpen}
            onToggle={onToggle}
          />
        ))}
      </AnimatePresence>
    </SortableContext>
  );
});

/** Criação inline no pé da coluna: Enter cria e mantém aberto; Esc ou blur vazio fecha. */
function AddInline({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (title: string) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);

  const submit = async () => {
    const t = title.trim();
    if (!t) return;
    setTitle("");
    await onAdd(t);
  };

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="add"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18 }}
          className="overflow-hidden"
        >
          <div className="p-2">
            <Input
              ref={ref}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
                if (e.key === "Escape") {
                  setTitle("");
                  onClose();
                }
              }}
              onBlur={() => !title.trim() && onClose()}
              placeholder="Nova tarefa…"
              className="h-8 text-sm"
            />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
