import { encodeXml, escapeXml, type RenderedPngPage } from "./office";
import { buildStoredZip, type ZipEntry } from "./text";

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const VISIO_NS = "http://schemas.microsoft.com/office/visio/2012/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types";

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Fit an image's aspect ratio inside a 10-inch page. */
function pageInches(width: number, height: number): { width: number; height: number } {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const scale = 10 / Math.max(safeWidth, safeHeight);
  return {
    width: Math.max(0.1, round4(safeWidth * scale)),
    height: Math.max(0.1, round4(safeHeight * scale)),
  };
}

function contentTypesXml(pages: readonly RenderedPngPage[]): string {
  const overrides = [
    '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>',
    '<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>',
    '<Override PartName="/visio/masters/masters.xml" ContentType="application/vnd.ms-visio.masters+xml"/>',
    '<Override PartName="/visio/windows.xml" ContentType="application/vnd.ms-visio.windows+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    ...pages.map(
      (_, index) =>
        `<Override PartName="/visio/pages/page${index + 1}.xml" ContentType="application/vnd.ms-visio.page+xml"/>`,
    ),
  ];
  return [
    XML_DECL,
    `<Types xmlns="${CONTENT_TYPES_NS}">`,
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    ...overrides,
    "</Types>",
  ].join("");
}

function rootRelsXml(): string {
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    "</Relationships>",
  ].join("");
}

function documentRelsXml(): string {
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/windows" Target="windows.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>',
    "</Relationships>",
  ].join("");
}

function mastersXml(): string {
  return [XML_DECL, `<Masters xmlns="${VISIO_NS}" xmlns:r="${REL_NS}" xml:space="preserve"/>`].join(
    "",
  );
}

function mastersRelsXml(): string {
  return [XML_DECL, `<Relationships xmlns="${PKG_REL_NS}"/>`].join("");
}

function coreXml(title: string): string {
  return [
    XML_DECL,
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:title>${escapeXml(title)}</dc:title>`,
    "<dc:creator>Atrium</dc:creator>",
    "<cp:lastModifiedBy>Atrium</cp:lastModifiedBy>",
    '<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:created>',
    '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:modified>',
    "</cp:coreProperties>",
  ].join("");
}

function appXml(pages: readonly RenderedPngPage[]): string {
  const titles = pages.map((page) => `<vt:lpstr>${escapeXml(page.title)}</vt:lpstr>`).join("");
  return [
    XML_DECL,
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
    "<Application>Microsoft Visio</Application>",
    "<AppVersion>16.0000</AppVersion>",
    "<DocSecurity>0</DocSecurity>",
    "<ScaleCrop>false</ScaleCrop>",
    '<HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Pages</vt:lpstr></vt:variant><vt:variant><vt:i4>',
    String(pages.length),
    "</vt:i4></vt:variant></vt:vector></HeadingPairs>",
    `<TitlesOfParts><vt:vector size="${pages.length}" baseType="lpstr">${titles}</vt:vector></TitlesOfParts>`,
    "<Company></Company>",
    "<LinksUpToDate>false</LinksUpToDate>",
    "<SharedDoc>false</SharedDoc>",
    "<HyperlinksChanged>false</HyperlinksChanged>",
    "</Properties>",
  ].join("");
}

function documentXml(): string {
  return [
    XML_DECL,
    `<VisioDocument xmlns="${VISIO_NS}" xmlns:r="${REL_NS}" xml:space="preserve">`,
    '<DocumentSettings TopPage="0" DefaultTextStyle="0" DefaultLineStyle="0" DefaultFillStyle="0" DefaultGuideStyle="0">',
    "<GlueSettings>1</GlueSettings>",
    "<SnapSettings>65847</SnapSettings>",
    "<SnapExtensions>34</SnapExtensions>",
    "<SnapAngles/>",
    "<DynamicGridEnabled>1</DynamicGridEnabled>",
    "<ProtectStyles>0</ProtectStyles>",
    "<ProtectShapes>0</ProtectShapes>",
    "<ProtectMasters>0</ProtectMasters>",
    "<ProtectBkgnds>0</ProtectBkgnds>",
    "</DocumentSettings>",
    "<Colors>",
    '<ColorEntry IX="0" RGB="#000000"/>',
    '<ColorEntry IX="1" RGB="#FFFFFF"/>',
    '<ColorEntry IX="2" RGB="#FF0000"/>',
    '<ColorEntry IX="3" RGB="#00FF00"/>',
    '<ColorEntry IX="4" RGB="#0000FF"/>',
    '<ColorEntry IX="5" RGB="#FFFF00"/>',
    '<ColorEntry IX="6" RGB="#FF00FF"/>',
    '<ColorEntry IX="7" RGB="#00FFFF"/>',
    '<ColorEntry IX="8" RGB="#800000"/>',
    '<ColorEntry IX="9" RGB="#008000"/>',
    '<ColorEntry IX="10" RGB="#000080"/>',
    '<ColorEntry IX="11" RGB="#808000"/>',
    '<ColorEntry IX="12" RGB="#800080"/>',
    '<ColorEntry IX="13" RGB="#008080"/>',
    '<ColorEntry IX="14" RGB="#C0C0C0"/>',
    '<ColorEntry IX="15" RGB="#808080"/>',
    '<ColorEntry IX="16" RGB="#999999"/>',
    '<ColorEntry IX="17" RGB="#CCCCCC"/>',
    "</Colors>",
    "<FaceNames>",
    '<FaceName NameU="Calibri" UnicodeRanges="-536859905 -1073732485 9 0" CharSets="536871423 0" Panos="2 15 5 2 2 2 4 3 2 4" Flags="325" Vendor="0"/>',
    "</FaceNames>",
    "<StyleSheets>",
    '<StyleSheet ID="0" NameU="No Style" Name="No Style">',
    '<Cell N="LineWeight" V="0.01"/>',
    '<Cell N="LineColor" V="#000000"/>',
    '<Cell N="LinePattern" V="1"/>',
    '<Cell N="LineCap" V="0"/>',
    '<Cell N="BeginArrow" V="0"/>',
    '<Cell N="EndArrow" V="0"/>',
    '<Cell N="BeginArrowSize" V="2"/>',
    '<Cell N="EndArrowSize" V="2"/>',
    '<Cell N="Rounding" V="0"/>',
    '<Cell N="FillForegnd" V="#FFFFFF"/>',
    '<Cell N="FillBkgnd" V="#000000"/>',
    '<Cell N="FillPattern" V="1"/>',
    '<Cell N="ShdwPattern" V="0"/>',
    '<Cell N="LeftMargin" V="0.05555555555555555" U="PT"/>',
    '<Cell N="RightMargin" V="0.05555555555555555" U="PT"/>',
    '<Cell N="TopMargin" V="0.05555555555555555" U="PT"/>',
    '<Cell N="BottomMargin" V="0.05555555555555555" U="PT"/>',
    '<Cell N="VerticalAlign" V="1"/>',
    '<Cell N="TextBkgnd" V="0"/>',
    '<Cell N="DefaultTabStop" V="0.5" U="IN"/>',
    '<Cell N="TextDirection" V="0"/>',
    '<Cell N="LockTextEdit" V="0"/>',
    '<Cell N="LockVtxEdit" V="0"/>',
    '<Cell N="LockCalcWH" V="0"/>',
    '<Cell N="LockCrop" V="0"/>',
    '<Cell N="LockAspect" V="0"/>',
    '<Cell N="LockMoveX" V="0"/>',
    '<Cell N="LockMoveY" V="0"/>',
    '<Cell N="LockDelete" V="0"/>',
    '<Cell N="LockSelect" V="0"/>',
    '<Cell N="LockFormat" V="0"/>',
    '<Cell N="LockFromGroupFormat" V="0"/>',
    '<Cell N="LockThemeColors" V="0"/>',
    '<Cell N="LockThemeEffects" V="0"/>',
    '<Cell N="LockThemeFonts" V="0"/>',
    '<Cell N="LockThemeConnectors" V="0"/>',
    '<Cell N="LockThemeIndex" V="0"/>',
    '<Cell N="LockThemeConnector" V="0"/>',
    '<Cell N="LockThemeConnectorIndex" V="0"/>',
    '<Cell N="LockVariation" V="0"/>',
    '<Cell N="ShdwOffsetX" V="0.1" U="IN"/>',
    '<Cell N="ShdwOffsetY" V="-0.1" U="IN"/>',
    '<Cell N="ShdwType" V="0"/>',
    '<Cell N="ShdwObliqueAngle" V="0"/>',
    '<Cell N="ShdwScaleFactor" V="1"/>',
    "</StyleSheet>",
    "</StyleSheets>",
    '<DocumentSheet NameU="Document" Name="Document" LineStyle="0" FillStyle="0" TextStyle="0">',
    '<Cell N="OutputFormat" V="0"/>',
    '<Cell N="LockPreview" V="0"/>',
    '<Cell N="AddMarkup" V="0"/>',
    '<Cell N="ViewMarkup" V="0"/>',
    '<Cell N="PreviewQuality" V="0"/>',
    '<Cell N="PreviewScope" V="0"/>',
    '<Cell N="DocLangID" V="1033"/>',
    "</DocumentSheet>",
    "</VisioDocument>",
  ].join("");
}

function windowsXml(pages: readonly RenderedPngPage[]): string {
  const windows = pages.map((page, index) => {
    const size = pageInches(page.width, page.height);
    return [
      `<Window ID="${index}" WindowType="Drawing" WindowState="1073741824" Page="${index}" ViewScale="-1" ViewCenterX="${size.width / 2}" ViewCenterY="${size.height / 2}">`,
      "<ShowRulers>1</ShowRulers>",
      "<ShowGrid>1</ShowGrid>",
      "<ShowPageBreaks>0</ShowPageBreaks>",
      "<ShowGuides>0</ShowGuides>",
      "<ShowConnectionPoints>1</ShowConnectionPoints>",
      "<GlueSettings>1</GlueSettings>",
      "<SnapSettings>65847</SnapSettings>",
      "<SnapExtensions>34</SnapExtensions>",
      "<DynamicGridEnabled>1</DynamicGridEnabled>",
      "<TabSplitterPos>0.5</TabSplitterPos>",
      "</Window>",
    ].join("");
  });
  return [
    XML_DECL,
    `<Windows ClientWidth="1600" ClientHeight="900" xmlns="${VISIO_NS}" xmlns:r="${REL_NS}" xml:space="preserve">`,
    ...windows,
    "</Windows>",
  ].join("");
}

function pagesXml(pages: readonly RenderedPngPage[]): string {
  const entries = pages.map((page, index) => {
    const size = pageInches(page.width, page.height);
    return [
      `<Page ID="${index}" NameU="Page-${index + 1}" Name="${escapeXml(page.title)}" IsCustomNameU="1" IsCustomName="1">`,
      `<Rel r:id="rId${index + 1}"/>`,
      '<PageSheet LineStyle="0" FillStyle="0" TextStyle="0">',
      `<Cell N="PageWidth" V="${size.width}" U="IN"/>`,
      `<Cell N="PageHeight" V="${size.height}" U="IN"/>`,
      '<Cell N="ShdwOffsetX" V="0.11811" U="IN"/>',
      '<Cell N="ShdwOffsetY" V="-0.11811" U="IN"/>',
      '<Cell N="PageScale" V="1" U="IN"/>',
      '<Cell N="DrawingScale" V="1" U="IN"/>',
      '<Cell N="DrawingSizeType" V="0"/>',
      '<Cell N="DrawingScaleType" V="0"/>',
      '<Cell N="InhibitSnap" V="0"/>',
      '<Cell N="UIVisibility" V="0"/>',
      '<Cell N="ShdwType" V="0"/>',
      '<Cell N="ShdwObliqueAngle" V="0"/>',
      '<Cell N="ShdwScaleFactor" V="1"/>',
      '<Cell N="DrawingResizeType" V="1"/>',
      '<Cell N="PageShapeSplit" V="1"/>',
      '<Cell N="PrintPageOrientation" V="1"/>',
      '<Cell N="PaperKind" V="0"/>',
      '<Cell N="PaperSource" V="0"/>',
      '<Cell N="PageLeftMargin" V="0" U="IN"/>',
      '<Cell N="PageRightMargin" V="0" U="IN"/>',
      '<Cell N="PageTopMargin" V="0" U="IN"/>',
      '<Cell N="PageBottomMargin" V="0" U="IN"/>',
      "</PageSheet>",
      "</Page>",
    ].join("");
  });
  return [
    XML_DECL,
    `<Pages xmlns="${VISIO_NS}" xmlns:r="${REL_NS}" xml:space="preserve">`,
    ...entries,
    "</Pages>",
  ].join("");
}

function pagesRelsXml(pages: readonly RenderedPngPage[]): string {
  const relationships = pages.map(
    (_, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page${index + 1}.xml"/>`,
  );
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    ...relationships,
    "</Relationships>",
  ].join("");
}

function pageRelsXml(index: number): string {
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${index}.png"/>`,
    "</Relationships>",
  ].join("");
}

function pageXml(page: RenderedPngPage): string {
  const size = pageInches(page.width, page.height);
  const pinX = round4(size.width / 2);
  const pinY = round4(size.height / 2);
  return [
    XML_DECL,
    `<PageContents xmlns="${VISIO_NS}" xmlns:r="${REL_NS}" xml:space="preserve">`,
    "<Shapes>",
    '<Shape ID="1" Type="Foreign" NameU="AtriumImage.1" Name="AtriumImage.1" LineStyle="0" FillStyle="0" TextStyle="0">',
    `<Cell N="PinX" V="${pinX}" U="IN"/>`,
    `<Cell N="PinY" V="${pinY}" U="IN"/>`,
    `<Cell N="Width" V="${size.width}" U="IN"/>`,
    `<Cell N="Height" V="${size.height}" U="IN"/>`,
    `<Cell N="LocPinX" V="${pinX}" U="IN"/>`,
    `<Cell N="LocPinY" V="${pinY}" U="IN"/>`,
    '<Cell N="Angle" V="0"/>',
    '<Cell N="FlipX" V="0"/>',
    '<Cell N="FlipY" V="0"/>',
    '<Cell N="ResizeMode" V="0"/>',
    '<Cell N="ObjType" V="2"/>',
    `<Cell N="ImgWidth" V="${size.width}"/>`,
    `<Cell N="ImgHeight" V="${size.height}"/>`,
    '<Cell N="ImgOffsetX" V="0"/>',
    '<Cell N="ImgOffsetY" V="0"/>',
    '<Cell N="LinePattern" V="0"/>',
    '<Cell N="FillPattern" V="0"/>',
    '<ForeignData ForeignType="Bitmap" CompressionType="PNG" CompressionLevel="0"><Rel r:id="rId1"/></ForeignData>',
    "</Shape>",
    "</Shapes>",
    "</PageContents>",
  ].join("");
}

/**
 * Build a valid Visio `.vsdx` OPC package with one page per rendered PNG image.
 * The pages embed the ticket-21 static renders as pictures; no editable shapes are claimed.
 */
export function buildVsdxPackage(
  pages: readonly RenderedPngPage[],
  meta: { title: string },
): Uint8Array {
  if (pages.length === 0) throw new Error("buildVsdxPackage needs at least one page.");
  const entries: ZipEntry[] = [
    { filename: "[Content_Types].xml", data: encodeXml(contentTypesXml(pages)) },
    { filename: "_rels/.rels", data: encodeXml(rootRelsXml()) },
    { filename: "docProps/core.xml", data: encodeXml(coreXml(meta.title)) },
    { filename: "docProps/app.xml", data: encodeXml(appXml(pages)) },
    { filename: "visio/document.xml", data: encodeXml(documentXml()) },
    { filename: "visio/_rels/document.xml.rels", data: encodeXml(documentRelsXml()) },
    { filename: "visio/masters/masters.xml", data: encodeXml(mastersXml()) },
    { filename: "visio/masters/_rels/masters.xml.rels", data: encodeXml(mastersRelsXml()) },
    { filename: "visio/windows.xml", data: encodeXml(windowsXml(pages)) },
    { filename: "visio/pages/pages.xml", data: encodeXml(pagesXml(pages)) },
    { filename: "visio/pages/_rels/pages.xml.rels", data: encodeXml(pagesRelsXml(pages)) },
  ];
  for (const [index, page] of pages.entries()) {
    const number = index + 1;
    entries.push(
      { filename: `visio/pages/page${number}.xml`, data: encodeXml(pageXml(page)) },
      {
        filename: `visio/pages/_rels/page${number}.xml.rels`,
        data: encodeXml(pageRelsXml(number)),
      },
      { filename: `visio/media/image${number}.png`, data: page.png },
    );
  }
  return buildStoredZip(entries);
}
