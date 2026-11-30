import { Shell } from './components/Shell.tsx';
import { useHashRoute } from './hooks/useHashRoute.ts';
import { AgentPage, RunDetailPage } from './pages/Agent.tsx';
import { ComposePage } from './pages/Compose.tsx';
import { GuidePage } from './pages/Guide.tsx';
import { HomePage } from './pages/Home.tsx';
import { IntentionDetailPage, IntentionsPage } from './pages/Intentions.tsx';
import { ProposalDetailPage, ProposalsPage } from './pages/Proposals.tsx';
import { RecordDetailPage, RecordsPage } from './pages/Records.tsx';
import { TasksPage } from './pages/Tasks.tsx';

export function App() {
  const route = useHashRoute();

  let page;
  switch (route.name) {
    case 'home':
      page = <HomePage />;
      break;
    case 'intentions':
      page = <IntentionsPage status={route.status} />;
      break;
    case 'intention':
      page = <IntentionDetailPage id={route.id} />;
      break;
    case 'records':
      page = <RecordsPage adapter={route.adapter} sourceType={route.sourceType} queueStatus={route.queueStatus} />;
      break;
    case 'record':
      page = <RecordDetailPage id={route.id} />;
      break;
    case 'tasks':
      page = <TasksPage status={route.status} />;
      break;
    case 'agent':
      page = <AgentPage />;
      break;
    case 'run':
      page = <RunDetailPage id={route.id} />;
      break;
    case 'proposals':
      page = <ProposalsPage status={route.status} />;
      break;
    case 'proposal':
      page = <ProposalDetailPage id={route.id} />;
      break;
    case 'compose':
      page = <ComposePage />;
      break;
    case 'guide':
      page = <GuidePage />;
      break;
  }

  return <Shell route={route}>{page}</Shell>;
}
