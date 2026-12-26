import { CheckSquare, ChartNoAxesColumn, Layers } from 'lucide-react';
import { dailyNotesPlugin } from './daily-notes.ts';
import type { BuiltinPlugin } from './host.ts';

/** Only reviewed code shipped with the application. Never discover code in a Space. */
export const BUILTIN_PLUGINS: readonly BuiltinPlugin[] = [
  dailyNotesPlugin,
  {
    id: 'tasks', label: 'Tasks', description: 'Checkboxes from every page, sorted by day.',
    view: { tab: 'tasks', label: 'Tasks', icon: CheckSquare },
    enabled: (features) => features.modules.tasks,
    setEnabled: (features, tasks) => ({ ...features, modules: { ...features.modules, tasks } }),
    actions: [],
  },
  {
    id: 'flashcards', label: 'Flashcards',
    description: 'List items tagged #card, reviewed like Anki. Progress stays on this device.',
    view: { tab: 'flashcards', label: 'Flashcards', icon: Layers },
    enabled: (features) => features.modules.flashcards,
    setEnabled: (features, flashcards) => ({ ...features, modules: { ...features.modules, flashcards } }),
    actions: [],
  },
  {
    id: 'screen-time', label: 'Screen time',
    description: 'Only on this device. Hiding this view also pauses tracking.',
    view: { tab: 'screen-time', label: 'Screen time', icon: ChartNoAxesColumn },
    device: {
      value: preferences => !preferences.hideScreenTime,
      update: (preferences, show) => ({ ...preferences, hideScreenTime: !show, ...(!show && { recording: false }) }),
    },
    enabled: () => false,
    setEnabled: features => features,
    actions: [],
  },
];
