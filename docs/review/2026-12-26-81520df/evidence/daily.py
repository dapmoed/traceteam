from playwright.sync_api import sync_playwright
from pathlib import Path
with sync_playwright() as pw:
 b=pw.chromium.launch()
 p=b.new_page(viewport=dict(width=1024,height=640),locale='ru-RU')
 p.set_default_timeout(4000)
 p.goto('http://localhost:15469/',wait_until='networkidle')
 t=p.get_by_test_id
 t('nav-daily').click()
 t('daily-discuss-TT-125').click()
 t('daily-notes').fill('Review815')
 t('daily-notes').blur()
 t('daily-finish').click()
 for phase in ['finished','returned']:
  if phase=='returned':
   t('nav-team').click()
   t('nav-daily').click()
  t('meeting-snapshot').wait_for()
  print(phase,t('daily-progress').inner_text(),t('snapshot-discussed').inner_text(),t('daily-notes').input_value(), 'Review815' in t('snapshot-markdown').inner_text())
  p.screenshot(path=str(Path(__file__).with_name(phase+'.png')),full_page=True)
 b.close()
