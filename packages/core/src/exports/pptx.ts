import { encodeXml, escapeXml, type RenderedPngPage } from "./office";
import { buildStoredZip, type ZipEntry } from "./text";

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PRESENTATION_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const SLIDE_WIDTH = 12192000;
const SLIDE_HEIGHT = 6858000;
const SLIDE_MARGIN = 228600;

function contentTypesXml(pages: readonly RenderedPngPage[]): string {
  const overrides = [
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>',
    '<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>',
    '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    ...pages.map(
      (_, index) =>
        `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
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
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    "</Relationships>",
  ].join("");
}

function presentationRelsXml(pages: readonly RenderedPngPage[]): string {
  const base = pages.length + 2;
  const relationships = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    ...pages.map(
      (_, index) =>
        `<Relationship Id="rId${index + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`,
    ),
    `<Relationship Id="rId${base}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>`,
    `<Relationship Id="rId${base + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>`,
    `<Relationship Id="rId${base + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>`,
  ];
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    ...relationships,
    "</Relationships>",
  ].join("");
}

function presPropsXml(): string {
  return [
    XML_DECL,
    `<p:presentationPr xmlns:a="${DRAWING_NS}" xmlns:r="${REL_NS}" xmlns:p="${PRESENTATION_NS}"/>`,
  ].join("");
}

function viewPropsXml(): string {
  return [
    XML_DECL,
    `<p:viewPr xmlns:a="${DRAWING_NS}" xmlns:r="${REL_NS}" xmlns:p="${PRESENTATION_NS}">`,
    '<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>',
    '<p:slideViewPr><p:cSldViewPr><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr>',
    "</p:viewPr>",
  ].join("");
}

function tableStylesXml(): string {
  return [
    XML_DECL,
    `<a:tblStyleLst xmlns:a="${DRAWING_NS}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
  ].join("");
}

function presentationXml(pages: readonly RenderedPngPage[]): string {
  const slides = pages
    .map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`)
    .join("");
  return [
    XML_DECL,
    `<p:presentation xmlns:a="${DRAWING_NS}" xmlns:r="${REL_NS}" xmlns:p="${PRESENTATION_NS}" saveSubsetFonts="1">`,
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>',
    `<p:sldIdLst>${slides}</p:sldIdLst>`,
    `<p:sldSz cx="${SLIDE_WIDTH}" cy="${SLIDE_HEIGHT}"/>`,
    '<p:notesSz cx="6858000" cy="9144000"/>',
    "</p:presentation>",
  ].join("");
}

const EMPTY_GRP_SP = [
  "<p:nvGrpSpPr>",
  '<p:cNvPr id="1" name=""/>',
  "<p:cNvGrpSpPr/>",
  "<p:nvPr/>",
  "</p:nvGrpSpPr>",
  "<p:grpSpPr>",
  "<a:xfrm>",
  '<a:off x="0" y="0"/>',
  '<a:ext cx="0" cy="0"/>',
  '<a:chOff x="0" y="0"/>',
  '<a:chExt cx="0" cy="0"/>',
  "</a:xfrm>",
  "</p:grpSpPr>",
].join("");

function slideMasterXml(): string {
  const level = (size: number, face: string) =>
    `<a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="${size}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${face}"/></a:defRPr></a:lvl1pPr>`;
  return [
    XML_DECL,
    `<p:sldMaster xmlns:a="${DRAWING_NS}" xmlns:r="${REL_NS}" xmlns:p="${PRESENTATION_NS}">`,
    "<p:cSld>",
    '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>',
    `<p:spTree>${EMPTY_GRP_SP}</p:spTree>`,
    "</p:cSld>",
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>',
    "<p:txStyles>",
    `<p:titleStyle>${level(4400, "+mj-lt")}</p:titleStyle>`,
    `<p:bodyStyle>${level(1800, "+mn-lt")}</p:bodyStyle>`,
    `<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>${level(1800, "+mn-lt")}</p:otherStyle>`,
    "</p:txStyles>",
    "</p:sldMaster>",
  ].join("");
}

function slideMasterRelsXml(): string {
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>',
    "</Relationships>",
  ].join("");
}

function slideLayoutXml(): string {
  return [
    XML_DECL,
    `<p:sldLayout xmlns:a="${DRAWING_NS}" xmlns:r="${REL_NS}" xmlns:p="${PRESENTATION_NS}" type="blank" preserve="1">`,
    '<p:cSld name="Blank">',
    `<p:spTree>${EMPTY_GRP_SP}</p:spTree>`,
    "</p:cSld>",
    "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>",
    "</p:sldLayout>",
  ].join("");
}

function slideLayoutRelsXml(): string {
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>',
    "</Relationships>",
  ].join("");
}

function themeXml(): string {
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return [
    XML_DECL,
    `<a:theme xmlns:a="${DRAWING_NS}" name="Atrium">`,
    "<a:themeElements>",
    '<a:clrScheme name="Atrium">',
    '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>',
    '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>',
    '<a:dk2><a:srgbClr val="1F497D"/></a:dk2>',
    '<a:lt2><a:srgbClr val="EEECE1"/></a:lt2>',
    '<a:accent1><a:srgbClr val="4F81BD"/></a:accent1>',
    '<a:accent2><a:srgbClr val="C0504D"/></a:accent2>',
    '<a:accent3><a:srgbClr val="9BBB59"/></a:accent3>',
    '<a:accent4><a:srgbClr val="8064A2"/></a:accent4>',
    '<a:accent5><a:srgbClr val="4BACC6"/></a:accent5>',
    '<a:accent6><a:srgbClr val="F79646"/></a:accent6>',
    '<a:hlink><a:srgbClr val="0000FF"/></a:hlink>',
    '<a:folHlink><a:srgbClr val="800080"/></a:folHlink>',
    "</a:clrScheme>",
    '<a:fontScheme name="Atrium">',
    '<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>',
    '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>',
    "</a:fontScheme>",
    '<a:fmtScheme name="Atrium">',
    `<a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst>`,
    `<a:lnStyleLst><a:ln w="9525">${solid}</a:ln><a:ln w="9525">${solid}</a:ln><a:ln w="9525">${solid}</a:ln></a:lnStyleLst>`,
    "<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>",
    `<a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst>`,
    "</a:fmtScheme>",
    "</a:themeElements>",
    "<a:objectDefaults/>",
    "<a:extraClrSchemeLst/>",
    "</a:theme>",
  ].join("");
}

function slideXml(page: RenderedPngPage): string {
  const availableWidth = SLIDE_WIDTH - SLIDE_MARGIN * 2;
  const availableHeight = SLIDE_HEIGHT - SLIDE_MARGIN * 2;
  const pixelWidth = Math.max(1, page.width);
  const pixelHeight = Math.max(1, page.height);
  const scale = Math.min(availableWidth / pixelWidth, availableHeight / pixelHeight);
  const width = Math.max(1, Math.round(pixelWidth * scale));
  const height = Math.max(1, Math.round(pixelHeight * scale));
  const x = Math.round((SLIDE_WIDTH - width) / 2);
  const y = Math.round((SLIDE_HEIGHT - height) / 2);
  return [
    XML_DECL,
    `<p:sld xmlns:a="${DRAWING_NS}" xmlns:r="${REL_NS}" xmlns:p="${PRESENTATION_NS}">`,
    "<p:cSld>",
    "<p:spTree>",
    EMPTY_GRP_SP,
    "<p:pic>",
    "<p:nvPicPr>",
    `<p:cNvPr id="2" name="Atrium render ${escapeXml(page.title)}" descr="${escapeXml(page.title)}"/>`,
    '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>',
    "<p:nvPr/>",
    "</p:nvPicPr>",
    '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>',
    "<p:spPr>",
    `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm>`,
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
    "</p:spPr>",
    "</p:pic>",
    "</p:spTree>",
    "</p:cSld>",
    "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>",
    "</p:sld>",
  ].join("");
}

function slideRelsXml(index: number): string {
  return [
    XML_DECL,
    `<Relationships xmlns="${PKG_REL_NS}">`,
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${index}.png"/>`,
    "</Relationships>",
  ].join("");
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
    "<Application>Microsoft Office PowerPoint</Application>",
    "<PresentationFormat>On-screen Show (16:9)</PresentationFormat>",
    `<Slides>${pages.length}</Slides>`,
    "<Notes>0</Notes>",
    "<HiddenSlides>0</HiddenSlides>",
    "<MMClips>0</MMClips>",
    "<ScaleCrop>false</ScaleCrop>",
    '<HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Slides</vt:lpstr></vt:variant><vt:variant><vt:i4>',
    String(pages.length),
    "</vt:i4></vt:variant></vt:vector></HeadingPairs>",
    `<TitlesOfParts><vt:vector size="${pages.length}" baseType="lpstr">${titles}</vt:vector></TitlesOfParts>`,
    "<Company></Company>",
    "<LinksUpToDate>false</LinksUpToDate>",
    "<SharedDoc>false</SharedDoc>",
    "<HyperlinksChanged>false</HyperlinksChanged>",
    "<AppVersion>16.0000</AppVersion>",
    "</Properties>",
  ].join("");
}

/**
 * Build a valid PowerPoint `.pptx` OOXML package with one slide per rendered PNG image.
 * Slides embed the ticket-21 static renders as pictures; no editable shapes are claimed.
 */
export function buildPptxPackage(
  pages: readonly RenderedPngPage[],
  meta: { title: string },
): Uint8Array {
  if (pages.length === 0) throw new Error("buildPptxPackage needs at least one slide.");
  const entries: ZipEntry[] = [
    { filename: "[Content_Types].xml", data: encodeXml(contentTypesXml(pages)) },
    { filename: "_rels/.rels", data: encodeXml(rootRelsXml()) },
    { filename: "docProps/core.xml", data: encodeXml(coreXml(meta.title)) },
    { filename: "docProps/app.xml", data: encodeXml(appXml(pages)) },
    { filename: "ppt/presentation.xml", data: encodeXml(presentationXml(pages)) },
    {
      filename: "ppt/_rels/presentation.xml.rels",
      data: encodeXml(presentationRelsXml(pages)),
    },
    { filename: "ppt/theme/theme1.xml", data: encodeXml(themeXml()) },
    { filename: "ppt/presProps.xml", data: encodeXml(presPropsXml()) },
    { filename: "ppt/viewProps.xml", data: encodeXml(viewPropsXml()) },
    { filename: "ppt/tableStyles.xml", data: encodeXml(tableStylesXml()) },
    { filename: "ppt/slideMasters/slideMaster1.xml", data: encodeXml(slideMasterXml()) },
    {
      filename: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      data: encodeXml(slideMasterRelsXml()),
    },
    { filename: "ppt/slideLayouts/slideLayout1.xml", data: encodeXml(slideLayoutXml()) },
    {
      filename: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      data: encodeXml(slideLayoutRelsXml()),
    },
  ];
  for (const [index, page] of pages.entries()) {
    const number = index + 1;
    entries.push(
      { filename: `ppt/slides/slide${number}.xml`, data: encodeXml(slideXml(page)) },
      {
        filename: `ppt/slides/_rels/slide${number}.xml.rels`,
        data: encodeXml(slideRelsXml(number)),
      },
      { filename: `ppt/media/image${number}.png`, data: page.png },
    );
  }
  return buildStoredZip(entries);
}
