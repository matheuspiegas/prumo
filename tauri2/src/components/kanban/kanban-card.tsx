import {
  createContext,
  forwardRef,
  memo,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { useIsPresent } from "motion/react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { motion } from "motion/react";
import { Calendar, Repeat } from "lucide-react";
import { recurrenceLabel } from "@/components/recurrence-select";
import { PriorityDot } from "@/components/priority-select";
import { SubtaskProgress } from "@/components/subtasks-list";
import { TagChip } from "@/components/tag-chip";
import { TaskId } from "@/components/task-id";
import { Checkbox } from "@/components/ui/checkbox";
import { dueLabel, type KanbanStatus, type Task } from "@/lib/api";
import { DUR_BASE, easeOut } from "@/lib/motion";
import { cn } from "@/lib/utils";

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** Visual do cartão Kanban (sem lógica de arrastar): usado na coluna e no DragOverlay. */
export const KanbanCardBody = forwardRef<
  HTMLDivElement,
  {
    task: Task;
    today: string;
    tomorrow: string;
    /** Cartão em arrasto: fica como "vaga" translúcida na coluna. */
    ghost?: boolean;
    /** Desativa hover/transições enquanto um arrasto está ativo para evitar repaints. */
    draggingBoard?: boolean;
    onToggle?: (done: boolean) => void;
  } & Omit<React.HTMLAttributes<HTMLDivElement>, "onToggle">
>(function KanbanCardBody(
  { task, today, tomorrow, ghost, draggingBoard, onToggle, className, ...rest },
  ref,
) {
  const label = dueLabel(task.due, today, tomorrow);
  const overdue = !!task.due && !task.done && task.due < today;
  const isToday = !!task.due && !task.done && task.due === today;
  const hasMeta =
    !!label ||
    !!task.dueTime ||
    task.priority > 0 ||
    !!task.recurrence ||
    task.subtasksTotal > 0 ||
    task.tags.length > 0;

  return (
    <div
      ref={ref}
      {...rest}
      className={cn(
        "flex cursor-pointer select-none flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-sm shadow-xs",
        !draggingBoard &&
          "transition-[background-color,opacity,box-shadow,border-color] duration-150 hover:border-border/80 hover:bg-accent/50 group-data-[dragging=true]/board:transition-none group-data-[dragging=true]/board:hover:border-border group-data-[dragging=true]/board:hover:bg-card",
        task.done && "opacity-60",
        ghost && "pointer-events-none opacity-30",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        {/* O checkbox não inicia o arrasto nem abre a tarefa. */}
        <span
          className="flex pt-0.5"
          onPointerDown={stop}
          onKeyDown={stop}
          onClick={stop}
        >
          <Checkbox
            checked={task.done}
            onCheckedChange={(c) => onToggle?.(c === true)}
            aria-label={`Concluir ${task.title}`}
          />
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 break-words leading-snug font-medium/90",
            task.done && "text-muted-foreground line-through",
          )}
        >
          {task.title}
        </span>
        <TaskId id={task.id} className="pt-px" />
      </div>
      {hasMeta && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-xs text-muted-foreground">
          {label && (
            <span
              className={cn(
                "inline-flex items-center gap-1",
                overdue && "font-medium text-destructive",
                isToday && "font-medium text-primary",
              )}
            >
              <Calendar className="size-3 shrink-0" />
              {label}
            </span>
          )}
          {task.dueTime && <span className="tabular-nums">{task.dueTime}</span>}
          <PriorityDot priority={task.priority} />
          {task.recurrence && (
            <Repeat
              className="size-3.5 shrink-0"
              aria-label={recurrenceLabel(task.recurrence)}
            >
              <title>{recurrenceLabel(task.recurrence)}</title>
            </Repeat>
          )}
          <SubtaskProgress
            done={task.subtasksDone}
            total={task.subtasksTotal}
          />
          {task.tags.slice(0, 2).map((t) => (
            <TagChip key={t} name={t} />
          ))}
          {task.tags.length > 2 && <span>+{task.tags.length - 2}</span>}
        </div>
      )}
    </div>
  );
});

const popInitial = { opacity: 0, height: 0, overflow: "hidden" as const };
const popAnimate = {
  opacity: 1,
  height: "auto" as const,
  transitionEnd: { overflow: "visible" as const },
};
const popExit = {
  opacity: 0,
  height: 0,
  overflow: "hidden" as const,
  transition: { duration: 0.18, ease: easeOut },
};
const popTransition = { duration: DUR_BASE, ease: easeOut };

/**
 * Entrada/saída do cartão (altura + fade). Fica DENTRO do nó ordenável para não conflitar
 * com o transform do dnd-kit. Sempre mantém o mesmo `<motion.div>` montado para que trocar
 * `presence` nunca desmonte os cartões existentes nem cause piscada ao soltar.
 */
/**
 * `presence` vem por contexto (e não por props) para que ligar/desligar a animação não
 * re-renderize todos os cartões: só o `motion.div` do Pop, com `children` estável.
 */
export const BoardPresence = createContext(true);

function Pop({ children }: { children: ReactNode }) {
  const presence = useContext(BoardPresence);
  return (
    <motion.div
      initial={presence ? popInitial : false}
      animate={popAnimate}
      exit={presence ? popExit : undefined}
      transition={popTransition}
    >
      <div className="pb-2">{children}</div>
    </motion.div>
  );
}

const ring =
  "group-focus-visible/card:ring-2 group-focus-visible/card:ring-ring/60";
const SORT_TRANSITION = {
  duration: 150,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
};

type CardProps = {
  task: Task;
  colId: KanbanStatus;
  today: string;
  tomorrow: string;
  canOpen: () => boolean;
  onOpen: (t: Task) => void;
  onToggle: (t: Task, done: boolean) => void;
};

/**
 * Conteúdo do cartão, memoizado. O dnd-kit re-renderiza todo `useSortable` a cada movimento do
 * ponteiro (o contexto público muda junto com `collisions`); isolar o conteúdo aqui evita
 * re-renderizar Pop/Checkbox/chips de todos os cartões a cada frame do arrasto.
 */
const CardInner = memo(function CardInner({
  task,
  today,
  tomorrow,
  ghost,
  canOpen,
  onOpen,
  onToggle,
}: Omit<CardProps, "colId"> & { ghost: boolean }) {
  return (
    <Pop>
      <KanbanCardBody
        task={task}
        today={today}
        tomorrow={tomorrow}
        ghost={ghost}
        onToggle={(done) => onToggle(task, done)}
        onClick={() => canOpen() && onOpen(task)}
        className={ring}
      />
    </Pop>
  );
});

export const KanbanCard = memo(function KanbanCard({
  task,
  colId,
  today,
  tomorrow,
  canOpen,
  onOpen,
  onToggle,
}: CardProps) {
  // Durante o arrasto o cartão que saiu da coluna fica montado por mais um commit (AnimatePresence)
  // enquanto o mesmo id já existe na coluna destino: id duplicado + espaço fantasma no layout.
  // Registra-o com id próprio e o esconde, para o layout e as colisões não oscilarem.
  const present = useIsPresent();
  const presence = useContext(BoardPresence);
  const leaving = !present && !presence;
  const data = useMemo(() => ({ colId }), [colId]);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isSorting,
  } = useSortable({
    id: leaving ? `saindo:${task.id}` : task.id,
    data,
    disabled: leaving,
    transition: SORT_TRANSITION,
  });

  // `will-change` só nos cartões que de fato se movem: promover todos a camadas de GPU
  // encarece a rasterização/memória no WebView2 sem ganho. CSS.Translate evita scaleX/scaleY.
  const moving = !!transform && (transform.x !== 0 || transform.y !== 0);
  const style = isSorting
    ? {
        transform: CSS.Translate.toString(transform) ?? undefined,
        transition,
        willChange: moving ? ("transform" as const) : undefined,
      }
    : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-task-id={task.id}
      hidden={leaving}
      className="group/card outline-none"
      {...attributes}
      aria-roledescription="tarefa arrastável"
      {...listeners}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !isDragging && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen(task);
          return;
        }
        listeners?.onKeyDown?.(e);
      }}
    >
      <CardInner
        task={task}
        today={today}
        tomorrow={tomorrow}
        ghost={isDragging}
        canOpen={canOpen}
        onOpen={onOpen}
        onToggle={onToggle}
      />
    </div>
  );
});

/** Cartão "levantado" no DragOverlay: anima só transform (scale/rotate) na GPU; sombra é estática. */
export function KanbanLiftedCard({
  task,
  today,
  tomorrow,
}: {
  task: Task;
  today: string;
  tomorrow: string;
}) {
  return (
    <motion.div
      initial={{ scale: 1, rotate: 0 }}
      animate={{ scale: 1.03, rotate: 1.8 }}
      transition={{ type: "spring", stiffness: 520, damping: 32 }}
      className="rounded-lg shadow-xl will-change-transform"
    >
      <KanbanCardBody
        task={task}
        today={today}
        tomorrow={tomorrow}
        draggingBoard
        className="cursor-grabbing"
      />
    </motion.div>
  );
}
