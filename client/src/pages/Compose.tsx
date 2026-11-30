import { RecordComposer } from '../components/RecordComposer.tsx';
import { PageHeader } from '../components/ui.tsx';

export function ComposePage() {
  return (
    <div className="max-w-xl">
      <PageHeader kicker="Note" title="What happened" description="Write the plan, the wait, or the update. I will read it from Home too." />
      <RecordComposer />
    </div>
  );
}
