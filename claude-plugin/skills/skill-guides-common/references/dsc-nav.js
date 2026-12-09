const LABELS = {
  it: { back: 'Torna indietro', title: 'Torna al punto da cui sei partito' },
  en: { back: 'Back', title: 'Go back to where you came from' },
}

function labelsForPageLanguage() {
  const lang = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase()
  return LABELS[lang] || LABELS.en
}

function arrivedFromAnotherPageOfThisSite() {
  if (!document.referrer) return false
  try {
    const from = new URL(document.referrer)
    return from.origin === location.origin && from.pathname !== location.pathname
  } catch {
    return false
  }
}

/**
 * Adds the "Back" link at the top of the article. It returns the reader to the exact point
 * they left, in this page or in the page they came from.
 */
function showBackLink() {
  if (document.querySelector('.dsc-back')) return
  const article = document.querySelector('article') || document.querySelector('main')
  if (!article || history.length < 2) return
  const labels = labelsForPageLanguage()
  const bar = document.createElement('div')
  bar.className = 'dsc-back'
  const link = document.createElement('a')
  link.href = '#'
  link.title = labels.title
  link.textContent = '← ' + labels.back
  link.addEventListener('click', (event) => {
    event.preventDefault()
    history.back()
  })
  bar.appendChild(link)
  article.insertBefore(bar, article.firstChild)
}

/**
 * Shows the "Back" link when the reader arrived from another page of the site, and as soon as
 * they jump to a section of the same page.
 */
function start() {
  if (arrivedFromAnotherPageOfThisSite()) showBackLink()
  window.addEventListener('hashchange', showBackLink)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
else start()
