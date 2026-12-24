# Excel regression fixtures

These are sample workbooks from Apache POI, copyright 2003–2026 The Apache
Software Foundation. This material includes work developed at the Apache
Software Foundation (https://www.apache.org/). The files are distributed
under the [Apache License 2.0](Apache-2.0.txt). They have empty core
document metadata to omit author details; workbook and sheet XML, formulas
and saved values are unchanged.

Source revision: [apache/poi@a621a6d](https://github.com/apache/poi/tree/a621a6d00469a75ebd3d4bf25567c5422f2ae93f/test-data/spreadsheet).

| Fixture | Upstream file | Producer metadata | Excel-saved formula values |
| --- | --- | --- | --- |
| `excel-formula-eval.xlsx` | `formula-eval.xlsx` | Microsoft Excel Online | Sheet1!D1 = 6.75 |
| `excel-simple-normal.xlsx` | `SimpleNormal.xlsx` | Microsoft Excel | Sheet Number 2!A7 = 10; Sheet Number 2!C7 = 3 |

The tests recalculate those values without using the cache as an input and
then compare the results with the embedded Excel cache.
