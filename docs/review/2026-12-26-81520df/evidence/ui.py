from playwright.sync_api import sync_playwright
from pathlib import Path
out=Path(__file__).parent
with sync_playwright() as pw:
 for engine in [pw.chromium,pw.webkit]:
  b=engine.launch()
  for w,h in [(375,667),(1024,640)]:
   p=b.new_page(viewport=dict(width=w,height=h),locale='ru-RU')
   p.goto('http://localhost:15469/'+('?phone=1' if w<500 else '?history=3y'),wait_until='networkidle')
   for view in (['home','week','tasks','team','analytics','more'] if w<500 else ['home','daily','team','analytics']):
    if view!='home':
     p.get_by_test_id(('phone-view-' if view=='week' else 'phone-nav-' if w<500 else 'nav-')+view).click(timeout=3000)
    p.wait_for_timeout(240)
    name=engine.name+str(w)+view
    p.screenshot(path=str(out/(name+'.png')))
    print(name,p.evaluate("""()=>[document.documentElement.scrollWidth,...[...document.querySelectorAll('button,h1,h2,h3,label,span')].filter(e=>e.clientWidth>0&&e.scrollWidth>e.clientWidth+3).slice(0,6).map(e=>[e.className,e.innerText.slice(0,24),e.clientWidth,e.scrollWidth])]"""))
   p.close()
  b.close()
