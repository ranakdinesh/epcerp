import { ValidatedInput } from "@/components/ui/validated-controls";
import { inspectionDateDisplay } from "@/lib/purchase-inspection-date";

export function InspectionDateInput({ name, date = "", required, className }: {
    name: string;
    date?: string;
    required?: boolean;
    className: string;
}) {
    return <ValidatedInput name={name} placeholder="DD-MM-YYYY" pattern="[0-9]{2}-[0-9]{2}-[0-9]{4}"
        title="Enter the date as DD-MM-YYYY" maxLength={10} defaultValue={inspectionDateDisplay(date)}
        required={required} className={className}/>;
}
