const fs = require('fs')
const path = require('path')
const https = require('https')
const { EDDATA_CACHE_DIR } = require('../../lib/consts')

const GALNET_TIMEOUT_MS = 10000

// Fetch GalNet news from official Elite Dangerous Community API
async function fetchGalNetNews () {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'cms.zaonce.net',
      path: '/en-GB/jsonapi/node/galnet_article?&sort=-published_at&page[offset]=0&page[limit]=50',
      method: 'GET',
      timeout: GALNET_TIMEOUT_MS,
      headers: {
        'User-Agent': 'EDData-Collector/1.0'
      }
    }

    const req = https.get(options, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`GalNet API returned status ${res.statusCode}`))
        return
      }

      let data = ''

      res.on('data', (chunk) => {
        data += chunk
      })

      res.on('end', () => {
        try {
          const json = JSON.parse(data)
          resolve(json)
        } catch (error) {
          reject(new Error('Failed to parse GalNet news JSON: ' + error.message))
        }
      })
    })

    req.on('timeout', () => {
      req.destroy()
      reject(new Error(`GalNet API request timed out after ${GALNET_TIMEOUT_MS}ms`))
    })

    req.on('error', (error) => {
      reject(new Error('Failed to fetch GalNet news: ' + error.message))
    })
  })
}

// Transform GalNet API response to simplified format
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

// Main execution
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

    // Save to cache - ONLY the articles array (not the wrapper object)
    fs.writeFileSync(outputPath, JSON.stringify(transformedNews.articles, null, 2))

    console.log(`✓ Saved ${transformedNews.count} GalNet articles to galnet-news.json`)
    console.timeEnd('Fetch GalNet news')
  } catch (error) {
    console.error('Failed to fetch GalNet news:', error.message)

    // Keep existing cached articles on transient outage; only create empty fallback if missing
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
