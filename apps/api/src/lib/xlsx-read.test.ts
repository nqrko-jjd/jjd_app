import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { readXlsxBuffer } from './xlsx-read.js';

// Classeur écrit comme par LibreOffice / Python : Target avant Id, accents en entités numériques.
test('xlsx : ordre des attributs indifférent et entités numériques décodées', () => {
  const files = {
    'xl/workbook.xml': strToU8('<workbook xmlns:r="r"><sheets><sheet xmlns:r="r" name="Prospects" sheetId="1" state="visible" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Type="ws" Target="/xl/worksheets/sheet1.xml" Id="rId1"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Soci&#233;t&#xE9;</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>BLM Immo</t></is></c></row></sheetData></worksheet>'),
  };
  const [sh] = readXlsxBuffer(zipSync(files));
  assert.equal(sh!.name, 'Prospects');
  assert.equal(sh!.rows.length, 2);
  assert.equal(Object.values(sh!.rows[0]!.cells)[0], 'Société');
});
