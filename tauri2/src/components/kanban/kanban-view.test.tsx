// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KanbanStatus, Task } from "@/lib/api";

const h = vi.hoisted(() => ({
  api: {
    listKanban: vi.fn(),
    moveKanban: vi.fn(),
    addKanbanTask: vi.fn(),
    setDone: vi.fn(),
    setTags: vi.fn(),
  },
}));

vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), api: h.api }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { KanbanView } from "./kanban-view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2026-11-30";
const TOMORROW = "2026-12-01";

const makeTask = (id: number, title: string, kanbanStatus: KanbanStatus, due: string | null = null): Task => ({
  id,
  title,
  notes: "",
  due,
  done: kanbanStatus === "done",
  source: "manual",
  status: "active",
  kanbanStatus,
  priority: 0,
  dueTime: null,
  recurrence: null,
  parentId: null,
  deletedAt: null,
  subtasksDone: 0,
  subtasksTotal: 0,
  tags: [],
});

const sampleTasks: Task[] = [
  makeTask(1, "Com data hoje", "todo", TODAY),
  makeTask(2, "Sem data no backlog", "todo", null),
  makeTask(3, "Implementar kanban", "in_progress", TOMORROW),
  makeTask(4, "Revisar PR", "review", null),
  makeTask(5, "Publicar versão", "done", TODAY),
];

let root: Root | null = null;
let container: HTMLDivElement;

async function renderView(onOpenTask = vi.fn()) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <TooltipProvider>
        <KanbanView
          today={TODAY}
          tomorrow={TOMORROW}
          refreshKey={0}
          activeTag={null}
          onClearTag={vi.fn()}
          onOpenTask={onOpenTask}
          pushUndo={vi.fn()}
        />
      </TooltipProvider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return onOpenTask;
}

describe("KanbanView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.api.listKanban.mockResolvedValue(sampleTasks);
    h.api.setDone.mockResolvedValue(undefined);
    h.api.moveKanban.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    container?.remove();
  });

  it("renderiza as 4 colunas e mostra tarefas com e sem data nos respectivos estados", async () => {
    await renderView();

    const cols = ["todo", "in_progress", "review", "done"].map((id) =>
      container.querySelector(`[data-kanban-col="${id}"]`),
    );
    expect(cols.every(Boolean)).toBe(true);

    expect(cols[0]!.textContent).toContain("A fazer");
    expect(cols[0]!.textContent).toContain("Com data hoje");
    expect(cols[0]!.textContent).toContain("Sem data no backlog");

    expect(cols[1]!.textContent).toContain("Em andamento");
    expect(cols[1]!.textContent).toContain("Implementar kanban");

    expect(cols[2]!.textContent).toContain("Em revisão");
    expect(cols[2]!.textContent).toContain("Revisar PR");

    expect(cols[3]!.textContent).toContain("Concluído");
    expect(cols[3]!.textContent).toContain("Publicar versão");
  });

  it("abre a visualização da tarefa ao clicar nela", async () => {
    const onOpenTask = await renderView();
    const card = container.querySelector('[data-task-id="3"] > div > div > div') as HTMLElement;
    expect(card).toBeTruthy();

    await act(async () => {
      card.click();
    });

    expect(onOpenTask).toHaveBeenCalledTimes(1);
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: 3, title: "Implementar kanban" }));
  });

  it("filtra tarefas por presença de data (Todas / Com data / Sem data)", async () => {
    await renderView();

    const buttons = Array.from(container.querySelectorAll('[aria-label="Filtro por data"] button')) as HTMLButtonElement[];
    const datedBtn = buttons.find((b) => b.textContent === "Com data")!;
    const undatedBtn = buttons.find((b) => b.textContent === "Sem data")!;

    await act(async () => {
      datedBtn.click();
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(container.textContent).toContain("Com data hoje");
    expect(container.textContent).not.toContain("Sem data no backlog");

    await act(async () => {
      undatedBtn.click();
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(container.textContent).not.toContain("Com data hoje");
    expect(container.textContent).toContain("Sem data no backlog");
  });
});
