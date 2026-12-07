import { NominationReferenceButton } from './NominationFormViewerModal';
import React from 'react';
import { RevisionIndicator } from './NominationRevisionControls';
import { Application, UserRole } from '../../types';

interface NominationQueueCardsProps {
  applications: Application[];
  userRole: UserRole;
  onOpen: (application: Application) => void;
  actionLabel: (application: Application) => string | null;
  renderActions?: (application: Application) => React.ReactNode;
  onRevise?: (application: Application) => void;
  canRevise?: (application: Application) => boolean;
}

export const NominationQueueCards: React.FC<NominationQueueCardsProps> = ({ applications, userRole, onOpen, actionLabel, renderActions, onRevise, canRevise }) => (
  <div className="divide-y divide-slate-100 @5xl:hidden" data-nomination-cards>
    {applications.map(application => (
      <article key={application.id} className="min-w-0 space-y-2 p-4 wrap-anywhere">
        <p className="break-words font-mono text-xs font-semibold text-blue-700"><NominationReferenceButton applicationId={application.id} referenceNumber={application.application_number} userRole={userRole} onRevise={onRevise && canRevise?.(application) ? () => onRevise(application) : undefined} /></p>
        <h3 className="break-words text-sm font-bold text-slate-950">{application.nominee_name}</h3>
        <p className="text-xs text-slate-500">{application.office_name}</p>
        <p className="break-words text-sm leading-5 text-slate-600">{application.award_name}</p>
        <p className="break-words text-xs text-slate-500">{application.processing_stage} · {application.status}</p>
        <RevisionIndicator application={application} />
        {actionLabel(application) && <button type="button" onClick={() => onOpen(application)} className="min-h-11 w-full rounded-lg border border-blue-200 bg-blue-50 px-4 text-sm font-semibold text-blue-700 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600">
          {actionLabel(application)}
        </button>}
        {renderActions?.(application)}
      </article>
    ))}
  </div>
);
