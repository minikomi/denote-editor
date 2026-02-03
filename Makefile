.PHONY: build clean stop start restart test publish

build:
	go build -o denote-srv ./cmd/srv

publish:
	go build -o publish-notes ./cmd/publish

clean:
	rm -f srv publish-notes

test:
	go test ./...
