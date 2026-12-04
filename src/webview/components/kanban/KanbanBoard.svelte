<script lang="ts">
  import type { Task, BoardTask, Milestone, TaskIdDisplayMode } from '../../lib/types';
  import KanbanColumn from './KanbanColumn.svelte';
  import MilestoneSection from './MilestoneSection.svelte';
  import {
    calculateOrdinalsForDrop,
    isDateSortedStatus,
    mapDropToFullColumn,
    sortCardsByOrdinal,
    type CardData,
  } from '../../../core/ordinalUtils';
  import { matchesSearch } from '../../lib/boardState';


  interface StatusColumn {
    status: string;
    label: string;
  }

  interface Props {
    tasks: BoardTask[];
    columns: StatusColumn[];
    milestoneGrouping: boolean;
    configMilestones: Milestone[];
    collapsedColumns: Set<string>;
    collapsedMilestones: Set<string>;
    taskIdDisplay: TaskIdDisplayMode;
    activeEditedTaskId?: string | null;
    selectedLabels?: string[];
    searchQuery?: string;
    /** Cards shown in the flat Done column (the last configured status). */
    doneShown?: number;
    onShowMoreDone?: () => void;
    onSelectTask: (taskId: string, taskMeta?: Pick<Task, 'filePath' | 'source' | 'branch'>) => void;
    onOpenTask: (taskId: string, taskMeta?: Pick<Task, 'filePath' | 'source' | 'branch'>) => void;
    onToggleColumnCollapse: (status: string) => void;
    onToggleMilestoneCollapse: (milestone: string) => void;
    onReadOnlyDragAttempt?: (task: BoardTask) => void;
    onReorderTasks: (updates: Array<{ taskId: string; ordinal: number }>) => void;
    onUpdateTaskStatus: (
      taskId: string,
      status: string,
      ordinal: number | undefined,
      additionalUpdates: Array<{ taskId: string; ordinal: number }>
    ) => void;
    onRequestCreateMilestone?: () => void;
  }

  let {
    tasks,
    columns,
    milestoneGrouping,
    configMilestones,
    collapsedColumns,
    collapsedMilestones,
    taskIdDisplay,
    activeEditedTaskId = null,
    selectedLabels = [],
    searchQuery = '',
    doneShown,
    onShowMoreDone,
    onSelectTask,
    onOpenTask,
    onToggleColumnCollapse,
    onToggleMilestoneCollapse,
    onReadOnlyDragAttempt,
    onReorderTasks,
    onUpdateTaskStatus,
    onRequestCreateMilestone,
  }: Props = $props();

  // Filter out subtasks (they are represented by progress on parent cards)
  let topLevelTasks = $derived(tasks.filter((t) => !t.parentTaskId));
  let searching = $derived(searchQuery.trim() !== '');
  // A subtask has no card: a search that matches it finds its parent card.
  let subtaskHitParents = $derived(
    new Set(tasks.filter((t) => t.parentTaskId && matchesSearch(t, searchQuery)).map((t) => t.parentTaskId))
  );
  // Label filter (OR) and search; with no filter this is `topLevelTasks` itself.
  // The empty-backlog message still reads the unfiltered list.
  let shownTasks = $derived(
    selectedLabels.length || searching
      ? topLevelTasks.filter(
          (t) =>
            (!selectedLabels.length || t.labels.some((l) => selectedLabels.includes(l))) &&
            (matchesSearch(t, searchQuery) || subtaskHitParents.has(t.id))
        )
      : topLevelTasks
  );
  // While the search keeps a collapsed column or group open, its header click does nothing.
  const noToggle = () => {};

  // Group tasks by milestone
  let milestoneGroups = $derived.by(() => {
    const milestoneMap: Record<string, BoardTask[]> = {};
    const uncategorized: BoardTask[] = [];
    const milestoneLabels = new Map(configMilestones.map((milestone) => [milestone.id, milestone.name]));

    // Groups come from every task, so a label filter empties a group instead of removing it
    const shown = new Set(shownTasks);
    for (const task of topLevelTasks) {
      const group = task.milestone ? (milestoneMap[task.milestone] ??= []) : uncategorized;
      if (shown.has(task)) group.push(task);
    }

    // Include all configured milestones (even empty ones)
    for (const m of configMilestones) {
      if (!milestoneMap[m.id]) {
        milestoneMap[m.id] = [];
      }
    }

    // Sort milestones: non-empty first, then empty; within each group,
    // configured IDs in order first, then others alphabetically by display label
    const configMilestoneIds = configMilestones.map((m) => m.id);
    const milestoneIds = Object.keys(milestoneMap).sort((a, b) => {
      const aEmpty = milestoneMap[a].length === 0 ? 1 : 0;
      const bEmpty = milestoneMap[b].length === 0 ? 1 : 0;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      const aIdx = configMilestoneIds.indexOf(a);
      const bIdx = configMilestoneIds.indexOf(b);
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
      if (aIdx !== -1) return -1;
      if (bIdx !== -1) return 1;
      return (milestoneLabels.get(a) || a).localeCompare(milestoneLabels.get(b) || b);
    });

    const groups = milestoneIds.map((id) => ({
      id,
      label: milestoneLabels.get(id) || id,
      tasks: milestoneMap[id],
    }));

    if (topLevelTasks.some((t) => !t.milestone)) {
      // Always place uncategorized group first (upstream behavior)
      groups.unshift({ id: null, label: 'Uncategorized', tasks: uncategorized });
    }

    return groups;
  });

  function handleDrop(
    taskId: string,
    newStatus: string,
    dropIndex: number,
    taskListElement: HTMLElement
  ) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    const originalStatus = task.status;

    // A date-sorted column ignores ordinals: a drop there writes the status only
    if (isDateSortedStatus(newStatus)) {
      if (originalStatus.toLowerCase() !== newStatus.toLowerCase()) {
        onUpdateTaskStatus(taskId, newStatus, undefined, []);
      }
      return;
    }

    // Get existing cards in the target column from DOM (current visual order)
    const existingCardsFromDom = [
      ...taskListElement.querySelectorAll('.task-card:not(.dragging)'),
    ].map((el) => ({
      taskId: (el as HTMLElement).dataset.taskId!,
      ordinal: (el as HTMLElement).dataset.ordinal
        ? parseFloat((el as HTMLElement).dataset.ordinal!)
        : undefined,
    }));

    // Filter out the dragged card if it's in the same column
    const existingCards: CardData[] = existingCardsFromDom.filter((c) => c.taskId !== taskId);

    const droppedCard: CardData = { taskId, ordinal: task.ordinal };

    // Calculate ordinals; a filtered column places the drop among its hidden cards too
    let ordinalUpdates;
    if (shownTasks !== topLevelTasks) {
      const fullColumn = sortCardsByOrdinal(
        topLevelTasks
          .filter((t) => t.id !== taskId && t.status.toLowerCase() === newStatus.toLowerCase())
          .map((t) => ({ taskId: t.id, ordinal: t.ordinal, priority: t.priority }))
      );
      const fullIndex = mapDropToFullColumn(existingCards, fullColumn, dropIndex);
      ordinalUpdates = calculateOrdinalsForDrop(fullColumn, droppedCard, fullIndex);
    } else {
      ordinalUpdates = calculateOrdinalsForDrop(existingCards, droppedCard, dropIndex);
    }

    if (originalStatus === newStatus) {
      // Same column - reorder
      if (ordinalUpdates.length === 0) return;
      onReorderTasks(ordinalUpdates);
    } else {
      // Different column - status change
      const droppedCardUpdate = ordinalUpdates.find((u) => u.taskId === taskId);
      const additionalUpdates = ordinalUpdates.filter((u) => u.taskId !== taskId);
      onUpdateTaskStatus(taskId, newStatus, droppedCardUpdate?.ordinal, additionalUpdates);
    }
  }
</script>

{#if topLevelTasks.length === 0}
  <div class="empty-state">No tasks found. Create tasks in your backlog/ folder.</div>
{:else if milestoneGrouping}
  <div class="kanban-board milestone-grouped">
    {#each milestoneGroups as group (group.id ?? '__uncategorized__')}
        <MilestoneSection
          milestoneId={group.id}
          milestoneLabel={group.label}
          tasks={group.tasks}
          {columns}
          collapsed={collapsedMilestones.has(group.id ?? '__uncategorized__') &&
            !(searching && group.tasks.length)}
          onToggleCollapse={searching && group.tasks.length ? noToggle : onToggleMilestoneCollapse}
          {taskIdDisplay}
          {activeEditedTaskId}
        {onSelectTask}
        {onOpenTask}
        {onReadOnlyDragAttempt}
        onDrop={handleDrop}
      />
    {/each}
    {#if onRequestCreateMilestone}
      <button
        type="button"
        class="add-milestone-btn"
        data-testid="create-milestone-btn"
        onclick={onRequestCreateMilestone}
      >
        + Milestone
      </button>
    {/if}
  </div>
{:else}
  <div class="kanban-board">
    {#each columns as col, i (col.status)}
      {@const columnTasks = shownTasks.filter((t) => t.status.toLowerCase() === col.status.toLowerCase())}
      {@const isDone = i === columns.length - 1 && isDateSortedStatus(col.status)}
      <KanbanColumn
        status={col.status}
        label={col.label}
        tasks={columnTasks}
        doneShown={isDone ? doneShown : undefined}
        onShowMoreDone={isDone ? onShowMoreDone : undefined}
        collapsed={collapsedColumns.has(col.status) && !(searching && columnTasks.length)}
        {taskIdDisplay}
        {activeEditedTaskId}
        onToggleCollapse={searching && columnTasks.length ? noToggle : onToggleColumnCollapse}
        {onSelectTask}
        {onOpenTask}
        {onReadOnlyDragAttempt}
        onDrop={handleDrop}
      />
    {/each}
  </div>
{/if}
