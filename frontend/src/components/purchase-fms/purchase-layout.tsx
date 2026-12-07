import Link from "next/link";
import type { ReactNode } from "react";
import { projectStatus } from "../projects/project-status";
import {DelayBadge} from "./dispatch-comparison";
import type { PurchaseProject } from "./data";

/** Project identity belongs to the process shell, not individual stages. */
export function PurchaseProjectHeader({project, status, scheduleHref, scheduleSelected}: {project: PurchaseProject; status: string; scheduleHref: string; scheduleSelected: boolean}) {
  return <header className="purchase-project-header">
    <div className="purchase-project-identity">
      <h1><span>{project.project_number}</span><span> · </span>{project.name}</h1>
      <div className="flex flex-wrap items-center gap-3">
        <span className="purchase-project-state">{projectStatus(project)}</span>
        <Link href={scheduleHref} className="inline-flex min-h-11 items-center text-sm font-semibold underline">
          {scheduleSelected ? "Back to purchase workflow" : "Purchase schedule"}
        </Link>
      </div>
    </div>
    <div className="purchase-progress-strip" role="status">
      <strong>Purchase progress: {project.progress_percent === null ? "Not recorded" : `${project.progress_percent}%`}</strong>
      <span className="flex flex-wrap items-center gap-2">{project.dispatch_delayed&&<DelayBadge>Dispatch delayed</DelayBadge>}{status}</span>
    </div>
  </header>;
}

/** Consistent hierarchy and right-aligned actions for stage and package screens. */
export function PurchaseSectionHeader({title, description, children}: {title: string; description?: ReactNode; children?: ReactNode}) {
  return <header className="purchase-section-header">
    <div className="purchase-section-heading"><h2>{title}</h2>{description && <p>{description}</p>}</div>
    {children && <div className="purchase-section-actions">{children}</div>}
  </header>;
}
