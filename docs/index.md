---
layout: home
hero:
  name: Dímelo
  text: Speak Spanish. Get graded in the background.
  tagline: How I built and deployed a spoken English→Spanish trainer on Render Workflows, Postgres and Express, as a one-click template.
  actions:
    - theme: brand
      text: How I built it
      link: /how-i-built-it
    - theme: alt
      text: Start the tutorial
      link: /tutorial/
    - theme: alt
      text: Read the friction log
      link: /friction-log
features:
  - icon: 🎙️
    title: Answer, then move on
    details: You say the Spanish out loud and go straight to the next card. Nothing waits on transcription or an LLM.
  - icon: ⚙️
    title: Grading runs on Render Workflows
    details: Each answer starts a workflow run with just an ID. Transcribe, grade and record steps retry on their own, and results stream back as they finish, in any order.
  - icon: 🧾
    title: Every attempt is a fact
    details: Postgres keeps an append-only record of each time you used a word correctly or not. What to study next is computed from those facts alone.
  - icon: 🚀
    title: One Blueprint, one click
    details: A single render.yaml defines the web service, workflow, database and this site. It deploys from a fresh fork with no AI keys. The only value you enter is a Render API key.
---
