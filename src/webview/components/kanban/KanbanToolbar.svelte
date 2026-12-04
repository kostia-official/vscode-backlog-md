<script lang="ts">
  import LabelFilter from '../shared/LabelFilter.svelte';

  let {
    milestoneGrouping,
    onToggleGrouping,
    labels,
    selected,
    onLabelsChange,
    searchQuery,
    onSearchChange,
  }: {
    milestoneGrouping: boolean;
    onToggleGrouping: (enabled: boolean) => void;
    labels: string[];
    selected: string[];
    onLabelsChange: (next: string[]) => void;
    searchQuery: string;
    onSearchChange: (query: string) => void;
  } = $props();
</script>

<div class="kanban-toolbar">
  <div class="grouping-toggle">
    <button
      class="grouping-btn"
      class:active={!milestoneGrouping}
      data-grouping="none"
      onclick={() => onToggleGrouping(false)}
    >
      All Tasks
    </button>
    <button
      class="grouping-btn"
      class:active={milestoneGrouping}
      data-grouping="milestone"
      onclick={() => onToggleGrouping(true)}
    >
      By Milestone
    </button>
  </div>
  <LabelFilter {labels} {selected} onChange={onLabelsChange} />
  <input
    type="text"
    class="search-input board-search"
    placeholder="Search tasks..."
    value={searchQuery}
    oninput={(e) => onSearchChange((e.target as HTMLInputElement).value)}
    data-testid="search-input"
  />
</div>

<style>
  .kanban-toolbar {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .board-search {
    flex: 0 1 240px;
    min-width: 80px;
    padding: 3px 8px;
    font-size: 12px;
  }
</style>
