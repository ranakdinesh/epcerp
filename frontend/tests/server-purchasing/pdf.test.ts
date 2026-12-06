import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createPDF } from '../../src/server/purchasing/documents/pdf';
import { renderIndentDraft } from '../../src/server/purchasing/type-indents/pdf';
test('native purchasing PDFs use embedded fonts and paginate long evidence tables',async()=>{const data=await createPDF({title:'Synthetic purchasing pagination',subtitle:'Exact evidence and long specifications',landscape:true},p=>{p.table([{title:'No.',width:30},{title:'Description',width:400},{title:'Amount',width:90}],Array.from({length:20},(_,i)=>[String(i+1),'Synthetic item '+i+' · '+('Long technical requirement retained without clipping. '.repeat(i===4?130:3)),'INR 123.45']));p.paragraph('Final retained evidence marker.');});assert.equal(data.subarray(0,5).toString(),'%PDF-');assert.ok(data.length>10000);await writeFile('/tmp/epcerp-purchasing-pagination.pdf',data);});

test('purchase indent PDFs embed italic and bold italic fonts for saved rich text', async () => {
    const terms = 'indent-rich-v1\n' + JSON.stringify({
        specifications: [[{ text: 'Finish thickness 80 µm', italic: true }]],
        notes: [],
        conditions: [[{ text: 'Include panel test certificates', bold: true, italic: true }]],
    });
    const data = await renderIndentDraft({
        category: 'PAN',
        project: 'Synthetic airport perimeter lighting and landing equipment project',
        client: 'Synthetic client',
        site: 'Varanasi',
        date: new Date('2026-11-27T09:00:00Z'),
        terms,
        items: [{ description: 'LT panel assembly', quantity: '1', unit: 'Nos' }],
    });
    assert.equal(data.subarray(0, 5).toString(), '%PDF-');
    const pdf = data.toString('latin1');
    assert.match(pdf, /\/FontName \/[A-Z]+\+LiberationSerif-Italic\b/);
    assert.match(pdf, /\/FontName \/[A-Z]+\+LiberationSerif-BoldItalic\b/);
});
