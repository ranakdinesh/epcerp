export function inspectionDateISO(value: string) {
    const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value.trim());
    return parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : value.trim();
}

export function inspectionDateDisplay(value: string) {
    return /^(\d{4})-(\d{2})-(\d{2})$/.test(value) ? value.split('-').reverse().join('-') : value;
}
