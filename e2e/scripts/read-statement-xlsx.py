"""Read the first worksheet of an OpenSpout statement download."""
import json
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'

with ZipFile(sys.argv[1]) as book:
    strings = []
    if 'xl/sharedStrings.xml' in book.namelist():
        shared = ET.fromstring(book.read('xl/sharedStrings.xml'))
        strings = [''.join(s.itertext()) for s in shared.findall(ns + 'si')]
    sheet = ET.fromstring(book.read('xl/worksheets/sheet1.xml'))
    rows = []
    for row in sheet.find(ns + 'sheetData'):
        fields = []
        for cell in row.findall(ns + 'c'):
            col = 0
            for letter in re.match(r'[A-Z]+', cell.attrib['r'])[0]:
                col = col * 26 + ord(letter) - ord('A') + 1
            fields.extend([''] * (col - len(fields)))
            value = cell.findtext(ns + 'v', '')
            if cell.get('t') == 's':
                value = strings[int(value)]
            elif cell.get('t') == 'inlineStr':
                value = ''.join(t.text or '' for t in cell.iter(ns + 't'))
            fields[col - 1] = value
        rows.append(fields)
print(json.dumps(rows))
