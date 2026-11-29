<script lang="ts" module>
  // The card being dragged, for when a re-render dropped its `.dragging` class
  let draggedTaskId: string | null = null;
</script>

<script lang="ts">
  import { isReadOnlyTask, type Task, type BoardTask, type TaskIdDisplayMode } from '../../lib/types';
  import TaskCard from '../shared/TaskCard.svelte';
  import { DONE_PAGE } from '../../lib/boardState';
  import {
    sortCardsByOrdinal,
    compareDoneNewestFirst,
    isDateSortedStatus,
    type CardData,
  } from '../../../core/ordinalUtils';

  interface Props {
    status: string;
    label: string;
    tasks: BoardTask[];
    /** Set on the flat Done column only: how many of its newest cards to render. */
    doneShown?: number;
    onShowMoreDone?: () => void;
    taskIdDisplay: TaskIdDisplayMode;
    activeEditedTaskId?: string | null;
    collapsed: boolean;
    milestone?: string;
    mini?: boolean;
    onToggleCollapse: (status: string) => void;
    onSelectTask: (taskId: string, taskMeta?: Pick<Task, 'filePath' | 'source' | 'branch'>) => void;
    onOpenTask: (taskId: string, taskMeta?: Pick<Task, 'filePath' | 'source' | 'branch'>) => void;
    onReadOnlyDragAttempt?: (task: BoardTask) => void;
    onDrop: (taskId: string, newStatus: string, dropIndex: number, taskListElement: HTMLElement) => void;
  }

  let {
    status,
    label,
    tasks,
    doneShown,
    onShowMoreDone,
    taskIdDisplay,
    activeEditedTaskId = null,
    collapsed,
    milestone,
    mini = false,
    onToggleCollapse,
    onSelectTask,
    onOpenTask,
    onReadOnlyDragAttempt,
    onDrop,
  }: Props = $props();

  let dropIndicatorIndex = $state<number | null>(null);

  // Detect "done"/"complete" columns for special sorting
  let isDoneColumn = $derived(isDateSortedStatus(status));

  // Sort tasks: done/complete columns newest done first, others by ordinal
  let sortedTasks = $derived.by(() => {
    if (isDoneColumn) return [...tasks].sort(compareDoneNewestFirst);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const cardData: CardData[] = tasks.map((t) => ({
      taskId: t.id,
      ordinal: t.ordinal,
      priority: t.priority,
    }));
    return sortCardsByOrdinal(cardData).map((cd) => byId.get(cd.taskId)!);
  });
  let renderedTasks = $derived(doneShown === undefined ? sortedTasks : sortedTasks.slice(0, doneShown));
  let hiddenCount = $derived(sortedTasks.length - renderedTasks.length);

  function findDraggedCard(taskId?: string | null): HTMLElement | null {
    const id = taskId || draggedTaskId;
    const dragging = document.querySelector('.task-card.dragging');
    return (dragging ?? (id ? document.querySelector(`.task-card[data-task-id="${CSS.escape(id)}"]`) : null)) as HTMLElement | null;
  }

  function handleHeaderClick(e: MouseEvent) {
    // Don't collapse when clicking on task cards
    if ((e.target as HTMLElement).closest('.task-card')) return;
    onToggleCollapse(status);
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'move';
    }

    const draggingCard = findDraggedCard();
    if (!draggingCard) return;
    const taskListElement = e.currentTarget as HTMLElement | null;
    if (!taskListElement) return;

    const dropTarget = getDropTarget(taskListElement, e, draggingCard);
    if (!dropTarget) {
      dropIndicatorIndex = renderedTasks.length;
      return;
    }
    // The indicator is drawn among the rendered cards, which include a card dragged in this column
    const index = getDropIndex(taskListElement, dropTarget, draggingCard);
    const draggedAt = renderedTasks.findIndex((t) => t.id === draggingCard.dataset.taskId);
    dropIndicatorIndex = draggedAt !== -1 && draggedAt <= index ? index + 1 : index;
  }

  function handleDragLeave(e: DragEvent) {
    // Only clear if leaving the list entirely
    const taskListElement = e.currentTarget as HTMLElement | null;
    if (taskListElement && !taskListElement.contains(e.relatedTarget as Node)) {
      clearDropIndicators();
    }
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    clearDropIndicators();

    const taskId = e.dataTransfer?.getData('text/plain');
    if (!taskId) return;
    const taskListElement = e.currentTarget as HTMLElement | null;
    if (!taskListElement) return;
    const droppedTask = sortedTasks.find((t) => t.id === taskId);
    if (droppedTask && isReadOnlyTask(droppedTask)) {
      onReadOnlyDragAttempt?.(droppedTask);
      return;
    }

    const draggingCard = findDraggedCard(taskId);
    if (!draggingCard) return;

    const dropTarget = getDropTarget(taskListElement, e, draggingCard);
    const dropIndex = getDropIndex(taskListElement, dropTarget, draggingCard);

    onDrop(taskId, status, dropIndex, taskListElement);
  }

  function getDropTarget(
    taskListElement: HTMLElement,
    e: DragEvent,
    draggedCard: HTMLElement
  ): HTMLElement | null {
    const cards = [...taskListElement.querySelectorAll('.task-card:not(.dragging)')].filter(
      (c) => c !== draggedCard
    );
    return (
      (cards.find((card) => {
        const rect = card.getBoundingClientRect();
        return e.clientY < rect.top + rect.height / 2;
      }) as HTMLElement) || null
    );
  }

  /** The drop position among the rendered cards other than the dragged one. */
  function getDropIndex(taskListElement: HTMLElement, dropTarget: HTMLElement | null, draggedCard: HTMLElement): number {
    const cards = [...taskListElement.querySelectorAll('.task-card:not(.dragging)')].filter((c) => c !== draggedCard);
    return dropTarget ? cards.indexOf(dropTarget) : cards.length;
  }

  function clearDropIndicators() {
    dropIndicatorIndex = null;
  }
</script>

<div
  class="kanban-column"
  class:collapsed
  data-status={status}
  data-milestone={milestone}
  data-testid="column-{status}"
>
  {#if mini}
    <div class="column-header-mini">
      <span class="column-title">{label}</span>
      <span class="column-count">{tasks.length}</span>
    </div>
  {:else}
    <div
      class="column-header"
      data-status={status}
      onclick={handleHeaderClick}
      onkeydown={(e) => e.key === 'Enter' && handleHeaderClick(e as unknown as MouseEvent)}
      role="button"
      tabindex="0"
    >
      <span class="collapse-icon">{collapsed ? '▸' : '▾'}</span>
      <span class="column-title">{label}</span>
      <span class="column-count">{tasks.length}</span>
    </div>
  {/if}
  <div
    class="task-list"
    class:drop-target={dropIndicatorIndex !== null}
    data-status={status}
    data-milestone={milestone}
    data-testid="task-list-{status}"
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
    role="list"
  >
    {#each renderedTasks as task, index (task.id)}
      {#if dropIndicatorIndex === index}
        <div class="drop-indicator"></div>
      {/if}
      <TaskCard {task} {taskIdDisplay} isActiveEdited={activeEditedTaskId === task.id} {onSelectTask} {onOpenTask} {onReadOnlyDragAttempt} ondragstart={() => (draggedTaskId = task.id)} ondragend={() => (draggedTaskId = null)} />
    {/each}
    {#if dropIndicatorIndex === renderedTasks.length}
      <div class="drop-indicator"></div>
    {/if}
    {#if hiddenCount > 0}
      <button type="button" class="grouping-btn done-show-more" data-testid="done-show-more" onclick={() => onShowMoreDone?.()}>
        {hiddenCount >= DONE_PAGE ? `Show ${DONE_PAGE} more (${hiddenCount} hidden)` : `Show ${hiddenCount} more`}
      </button>
    {/if}
  </div>
</div>

<style>
  .done-show-more {
    width: 100%;
    margin-top: 4px;
  }
</style>
