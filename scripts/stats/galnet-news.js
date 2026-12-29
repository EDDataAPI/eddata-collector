const fs = require('fs')
const path = require('path')
const { EDDATA_CACHE_DIR } = require('../../lib/consts')

const GALNET_URL = 'https://cms.zaonce.net/en-GB/jsonapi/node/galnet_article?&sort=-published_at&page[offset]=0&page[limit]=50'
const GALNET_TIMEOUT_MS = 10000

async function fetchGalNetNews () {
  const response = await fetch(GALNET_URL, {
    signal: AbortSignal.timeout(GALNET_TIMEOUT_MS),
    headers: { 'User-Agent': 'EDData-Collector/1.2' }
  })

  if (!response.ok) {
    throw new Error(`GalNet API returned status ${response.status}`)
  }

  return response.json()
}

function transformGalNetNews (apiResponse) {
  if (!apiResponse?.data || !Array.isArray(apiResponse.data)) {
    return { articles: [], timestamp: new Date().toISOString(), count: 0 }
  }

  const articles = apiResponse.data.map(article => ({
    id: article.id,
    title: article.attributes?.title || 'Untitled',
    content: article.attributes?.body?.value || '',
    date: article.attributes?.published_at || article.attributes?.created,
    image: article.attributes?.field_galnet_image?.url || null,
    slug: article.attributes?.field_slug || null
  }))

  return {
    articles,
    timestamp: new Date().toISOString(),
    source: 'cms.zaonce.net',
    count: articles.length
  }
}

;(async () => {
  console.log('Fetching GalNet news…')
  console.time('Fetch GalNet news')

  const outputPath = path.join(EDDATA_CACHE_DIR, 'galnet-news.json')

  try {
    const apiResponse = await fetchGalNetNews()
    const transformedNews = transformGalNetNews(apiResponse)

    if (!fs.existsSync(EDDATA_CACHE_DIR)) {
      fs.mkdirSync(EDDATA_CACHE_DIR, { recursive: true })
    }

    fs.writeFileSync(outputPath, JSON.stringify(transformedNews.articles, null, 2))
    console.log(`✓ Saved ${transformedNews.count} GalNet articles to galnet-news.json`)
    console.timeEnd('Fetch GalNet news')
  } catch (error) {
    console.error('Failed to fetch GalNet news:', error.message)

    if (!fs.existsSync(outputPath)) {
      if (!fs.existsSync(EDDATA_CACHE_DIR)) {
        fs.mkdirSync(EDDATA_CACHE_DIR, { recursive: true })
      }
      fs.writeFileSync(outputPath, JSON.stringify([], null, 2))
      console.log('✓ Created empty galnet-news.json fallback')
    } else {
      console.log('ℹ️  Keeping existing galnet-news.json cache')
    }

    console.timeEnd('Fetch GalNet news')
  }
})()
