// number of context characters to show on each side of a match within a segment
var segmentContext = 90;

// Fields searched for the query, in priority order. A page matches if the
// normalized query appears as a substring in any of these.
var searchKeys = ["title", "contents", "tags", "categories"];

var searchQuery = param("s");
var filterCats = paramAll("cat");
var filterTags = paramAll("tag");

if (searchQuery || filterCats.length > 0 || filterTags.length > 0) {
    executeSearch(searchQuery, filterCats, filterTags);
} else {
    $('#search-results').append("<p>" + escapeHtml(search_i18n.prompt) + "</p>");
}

function executeSearch(searchQuery, filterCats, filterTags) {
    fetch(search_index_url)
        .then(response => {
            if (!response.ok) {
                throw new Error('Network response was not ok');
            }
            return response.json();
        })
        .then(data => {
            var pages = data;

            // apply category and tag filters first
            if (filterCats.length > 0) {
                pages = pages.filter(function(p) {
                    return filterCats.every(function(c) {
                        return (p.categories || []).includes(c);
                    });
                });
            }
            if (filterTags.length > 0) {
                pages = pages.filter(function(p) {
                    return filterTags.every(function(t) {
                        return (p.tags || []).includes(t);
                    });
                });
            }

            var result;
            if (searchQuery) {
                result = substringSearch(pages, searchQuery);
            } else {
                // no text query — show all filtered pages
                result = pages.map(function(p) { return {item: p, query: ""}; });
            }

            if (result.length > 0) {
                populateResults(result);
            } else {
                let el = document.getElementById('search-results');
                el.innerHTML = el.innerHTML + "<p>" + escapeHtml(search_i18n.noResults) + "</p>";
            }
        })
    .catch(error => {
        console.log('Fetch error:', error);
    });
}

// Exact (case- and diacritic-insensitive) substring search. A page is a match
// if the normalized query occurs as a literal substring in any searched field.
function substringSearch(pages, query) {
    var nQuery = normalize(query);
    if (!nQuery) return [];

    return pages.filter(function(p) {
        return searchKeys.some(function(key) {
            var value = p[key];
            if (value == null) return false;
            var text = Array.isArray(value) ? value.join(" ") : String(value);
            return normalize(text).includes(nQuery);
        });
    }).map(function(p) {
        return {item: p, query: query};
    });
}

// Normalize text for matching: lowercase and strip diacritics. The transform
// is position-preserving — each input character maps to exactly one output
// character — so index ranges found in the normalized string map directly back
// onto the original string for highlighting.
function normalize(str) {
    return String(str)
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "") // drop combining marks (decomposed)
        .normalize("NFC");
}

function populateResults(result) {
  $.each(result,function(key,value) {
    var contents = value.item.contents || "";
    var snippet = buildSnippet(contents, value.query);
    var title = highlightText(value.item.title || "", value.query);
    var categories = renderTerms(value.item.categories, value.query, filterCats);
    var tags = renderTerms(value.item.tags, value.query, filterTags);

    //pull template from hugo template definition
    var templateDefinition = $('#search-result-template').html();

    //replace values
    var output = render(templateDefinition,{key:key,title:title,link:value.item.permalink,tags:tags,categories:categories,snippet:snippet});
    $('#search-results').append(output);
  });
}

// Render a list of terms (tags or categories) as a comma-separated list,
// matching the tags/categories style used on posts. When a term matches the
// active text query its matching substring is wrapped in <mark>; when a term
// is one of the active filters for that taxonomy the whole term is wrapped in
// <mark> so the selected tag/category stands out.
function renderTerms(terms, query, activeFilters) {
  if (!Array.isArray(terms) || terms.length === 0) return "";

  var nQuery = normalize(query);
  var filters = (activeFilters || []).map(normalize);

  return terms.map(function(term) {
    var nTerm = normalize(term);
    if (filters.indexOf(nTerm) !== -1) {
      return "<mark>" + escapeHtml(term) + "</mark>";
    }
    if (nQuery && nTerm.includes(nQuery)) {
      return highlightText(term, query);
    }
    return escapeHtml(term);
  }).join(", ");
}

// Escape a short piece of text (e.g. a title) and wrap every case/diacritic-
// insensitive occurrence of the query in a <mark> element. Returns HTML.
function highlightText(text, query) {
  var nText = normalize(text);
  var nQuery = normalize(query);

  // Fall back to plain escaped text when there is no query, no match, or when
  // normalization shifted positions (so marks can't land on wrong characters).
  if (!nQuery || nText.length !== text.length || !nText.includes(nQuery)) {
    return escapeHtml(text);
  }

  var pieces = [];
  var cursor = 0;
  var from = 0;
  while (true) {
    var at = nText.indexOf(nQuery, from);
    if (at === -1) break;
    pieces.push(escapeHtml(text.substring(cursor, at)));
    pieces.push("<mark>" + escapeHtml(text.substring(at, at + nQuery.length)) + "</mark>");
    cursor = at + nQuery.length;
    from = cursor;
  }
  pieces.push(escapeHtml(text.substring(cursor)));
  return pieces.join("");
}

// Build an HTML snippet made of the segments of the page content that contain
// the query. Each occurrence of the query is wrapped in a <mark> element. When
// the content holds no occurrence (e.g. the hit was only in the title or tags)
// we fall back to the beginning of the content.
function buildSnippet(contents, query) {
  var ranges = query ? collectContentRanges(contents, query) : [];

  if (ranges.length === 0) {
    return "<span class=\"search-segment\">" + escapeHtml(contents.substring(0, segmentContext * 2)) + "…</span>";
  }

  var segments = ranges.map(function(range) {
    return renderSegment(contents, range);
  });

  return segments.join("");
}

// Find every occurrence of the normalized query in the normalized content,
// expand each by segmentContext on both sides, and merge overlapping/adjacent
// windows so segments don't repeat the same text. Index ranges are valid on
// the original content because normalize() is position-preserving.
function collectContentRanges(contents, query) {
  var nContents = normalize(contents);
  var nQuery = normalize(query);
  if (!nQuery) return [];

  // Highlighting maps normalized indices back onto the original string, which
  // is only safe when normalization preserved length (true for precomposed/NFC
  // source, which Hugo content is). If it didn't, skip highlighting to avoid
  // misaligned marks — the match itself is still reported via the fallback.
  if (nContents.length !== contents.length) return [];

  var windows = [];
  var from = 0;
  while (true) {
    var at = nContents.indexOf(nQuery, from);
    if (at === -1) break;
    var matchStart = at;
    var matchEnd = at + nQuery.length - 1; // inclusive
    var start = Math.max(0, matchStart - segmentContext);
    var end = Math.min(contents.length, matchEnd + 1 + segmentContext);
    windows.push({start: start, end: end, hits: [[matchStart, matchEnd]]});
    from = at + nQuery.length;
  }

  if (windows.length === 0) return [];

  windows.sort(function(a, b) { return a.start - b.start; });

  var merged = [windows[0]];
  for (var i = 1; i < windows.length; i++) {
    var last = merged[merged.length - 1];
    var cur = windows[i];
    if (cur.start <= last.end) {
      last.end = Math.max(last.end, cur.end);
      last.hits = last.hits.concat(cur.hits);
    } else {
      merged.push(cur);
    }
  }

  return merged;
}

// Render a single segment: the slice of content for a merged window, with each
// hit inside it wrapped in <mark>, and leading/trailing ellipses when the
// segment doesn't touch the start/end of the document.
function renderSegment(contents, range) {
  var pieces = [];
  var cursor = range.start;

  range.hits
    .sort(function(a, b) { return a[0] - b[0]; })
    .forEach(function(hit) {
      var hs = hit[0];
      var he = hit[1] + 1; // exclusive
      if (hs < cursor) return; // overlapping hit already covered
      pieces.push(escapeHtml(contents.substring(cursor, hs)));
      pieces.push("<mark>" + escapeHtml(contents.substring(hs, he)) + "</mark>");
      cursor = he;
    });

  pieces.push(escapeHtml(contents.substring(cursor, range.end)));

  var prefix = range.start > 0 ? "…" : "";
  var suffix = range.end < contents.length ? "…" : "";

  return "<span class=\"search-segment\">" + prefix + pieces.join("") + suffix + "</span>";
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function param(name) {
    const params = new URLSearchParams(window.location.search);
    return params.get(name) || "";
}

function paramAll(name) {
    const params = new URLSearchParams(window.location.search);
    return params.getAll(name);
}

function render(templateString, data) {
  var conditionalMatches,conditionalPattern,copy;
  conditionalPattern = /\$\{\s*isset ([a-zA-Z]*) \s*\}(.*)\$\{\s*end\s*}/g;
  copy = templateString;
  while ((conditionalMatches = conditionalPattern.exec(templateString)) !== null) {
    if(data[conditionalMatches[1]]){
      copy = copy.replace(conditionalMatches[0],conditionalMatches[2]);
    }else{
      copy = copy.replace(conditionalMatches[0],'');
    }
  }
  templateString = copy;
  var key, find, re;
  for (key in data) {
    find = '\\$\\{\\s*' + key + '\\s*\\}';
    re = new RegExp(find, 'g');
    templateString = templateString.replace(re, data[key]);
  }
  return templateString;
}
