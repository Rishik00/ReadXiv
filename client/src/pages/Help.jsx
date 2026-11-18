import { PageHeader, PageShell } from '../components/ui/page-shell'
import { displayKey, KEYMAP } from '../lib/keymap'

export default function Help() {
  // Rendered from the same keymap the handlers use, so this page can't list a key that doesn't work.
  const sections = Object.values(KEYMAP).map((section) => ({
    title: section.title,
    note: section.note,
    items: Object.values(section.bindings).map((binding) => [binding.display || binding.keys.map(displayKey).join(' / '), binding.label]),
  }))

  return (
    <PageShell width="small">
      <PageHeader title="Help" description="Keyboard shortcuts and commands." />

      <div className="space-y-10">
        {sections.map((section) => (
          <div key={section.title}>
            <h2 className="mb-4 text-small font-semibold text-foreground uppercase tracking-wider">
              {section.title}
            </h2>
            <div className="space-y-2">
              {section.items.map(([key, desc]) => (
                <div
                  key={key}
                  className="flex items-baseline gap-4 py-2 border-b border-border/50 last:border-0"
                >
                  <kbd className="shrink-0 font-mono text-small px-2.5 py-1 rounded-md bg-surface border border-border min-w-[160px]">
                    {key}
                  </kbd>
                  <span className="text-small text-muted">{desc}</span>
                </div>
              ))}
            </div>
            {section.note && <p className="mt-3 text-small text-muted">{section.note}</p>}
          </div>
        ))}
      </div>

      <div className="mt-10">
        <h2 className="mb-4 text-small font-semibold text-foreground uppercase tracking-wider">
          Todoist
        </h2>
        <p className="text-small text-muted mb-3">
          In Library, Schedule / Edit schedule opens a short dialog to set due date and priority when adding a paper to Todoist, or to update an existing link.
          Complete tasks in Todoist when you are done. The server calls Todoist for you; your API token never goes to the browser.
        </p>
      </div>

      <p className="mt-12 text-small text-muted">
        From Home, press{' '}
        <kbd className="px-1.5 py-0.5 rounded bg-border font-mono text-small">?</kbd> to open Help.
      </p>
    </PageShell>
  )
}
