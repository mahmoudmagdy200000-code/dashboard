# Studio screen-to-test audit

The matrix covers all 120 images in the 5 December Studio manifest. The set contains 57 destinations, 61 captured states and two reference images. All image bytes were decoded and checked against the manifest SHA-256. The gallery was reviewed in contact sheets. Each of the 118 destination/state rows maps to an existing React source file at Dashboard commit `754007d076e834e19fd62953f2fd4ec29fd71d18`. A detail may map to its parent when its Studio action is missing. The difference column identifies the unsupported action in that case.

## Reading the evidence

- The role column identifies the role depicted in Studio. Check the release candidate's authenticated grants, organization and module entitlements before exercising an action. System admin and company admin have distinct scopes.
- API paths are source-derived calls from the corresponding page or state. They are relative to the Dashboard API client. Path placeholders denote runtime IDs. In procurement, `{procBase}` resolves to `/procurement` for a platform procurement principal without a company and `/company/me/procurement` otherwise. Hook file and line references are relative to `artifacts/mockup-sandbox/src/`.
- Base rows summarize the component's calls. Detail rows narrow the list to hooks for the pictured state. Hook definitions with dynamically constructed URLs may require following their helper. Some actions are local filters, navigation or Studio-only controls. A source path does not establish the deployed API, response, auth decision or financial effect.
- Related tests are reuse leads. Unit, source or mocked component checks can coexist with browser tests in the same row. The refreshed acceptance suite's WEB-01 and purchase journeys drive CompanyDashboard, a different entry point. They need independent execution before they can attest that surface.
- The forbidden-access column gives a specific negative actor/scope to exercise with a synthetic fixture. It does not grant a role blanket permission across all records. The two documentation images count toward asset indexing only.
- Related business IDs connect selected screens to existing cycles from the handoff inventory. Multiple captures can represent a single flow. Never add Studio row counts to financial acceptance counts. All 118 runtime rows are NOT_RUN pending matching candidate evidence.

## Differences affecting test design

| Studio state | Observed implementation or approved rule |
|---|---|
| 300 supplier accepts and dates an order | SupNewOrders provides an inline date input and accept action. Reject uses a reason dialog. |
| 302 supplier delivery | SupAccepted renders separate prepare, dispatch and supplier delivery acknowledgements. Verify physical receipt and stock from the receiving workflow. |
| 311–312 supplier order and history | ProcSuppliers exposes create/edit supplier, rating, activation and export. No matching order-create or delivery history action was found in that component. |
| 313, 317 sales detail and daily count scope | ASABPrototype routes these captures to separate AccSalesDetail and AccInventoryItems components. |
| 314 expense invoice | Accountant invoice verification and owner expense authorization must be asserted separately. |
| 328 funding | Accountant records execution for an approved funding request. Final credit requires actual branch receipt. |
| 336 branch close form | BranchOverview links to branch-upload. The photographed close dialog is absent in the mapped component. Track the supported close flow in native acceptance. |
| 338 replacement | BranchEmployees lists employees and supports creation. The Studio replacement state has no corresponding mutation in this component. |
| 334–335 ERP | HeadERP contains preflight, batch history and file download. Acceptance needs the downloaded workbook, signed source values and audit trail. |
| Internal transfers | The gallery contains no independent destination. The approved stock movement and both branch balances need business-flow acceptance outside the image list. |

A UI difference alone does not establish a product defect. No write was made to a deployed environment during this audit.
