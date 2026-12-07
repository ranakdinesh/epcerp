export function words(n: bigint): string { const ones = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'], tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']; if (n < BigInt(20))
    return ones[Number(n)]; if (n < BigInt(100))
    return tens[Number(n / BigInt(10))] + (n % BigInt(10) ? ' ' + ones[Number(n % BigInt(10))] : ''); for (const [value, label] of [['10000000', 'Crore'], ['100000', 'Lakh'], ['1000', 'Thousand'], ['100', 'Hundred']]) {
    const v = BigInt(value);
    if (n >= v)
        return words(n / v) + ' ' + label + (n % v ? ' ' + words(n % v) : '');
} return ''; }
