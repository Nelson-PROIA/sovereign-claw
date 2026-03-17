.PHONY: install start web demo reset nuke docker-setup

REQUEST ?= Add a search bar to the task board page that filters tasks by title in real time

install:
	npm install

start:
	npx tsx src/orchestrator.ts --mode web

web:
	npx tsx src/orchestrator.ts --mode web

demo:
	bash scripts/demo.sh "$(REQUEST)"

reset:
	bash scripts/reset.sh

nuke:
	bash scripts/nuke-github.sh

docker-setup:
	bash scripts/docker-setup.sh
