# Docker image build rules

## Publishing

The GitHub Actions workflow at `.github/workflows/publish-docker.yml` builds and publishes the Docker image to GitHub Container Registry when a version tag matching `v*` is pushed (for example, `v3.0.1`). Pushes to branches do not publish images.

Each version tag publishes three image tags:

- `v3.0.1` (the version tag)
- `latest`
- `sha-<commit>`

After the first successful publish, set the package visibility to **Public** in the repository's GitHub Packages settings so users can pull the image without signing in.

## Local development

`docker-compose.dev.yml` is a standalone Compose file that builds the image from the local checkout. Use it to test image changes without publishing them:

```sh
docker compose -f docker-compose.dev.yml up --build
```

Replace the `WEB_PASSWORD` placeholder in `docker-compose.dev.yml` before starting the service.

`docker-compose.yml` uses the published image and is intended for deployment without cloning the repository.

## Demo content

To preview the content server with demo data without mixing fixtures into real downloads, change the volume in `docker-compose.dev.yml` from `./data:/data` to `./demo-data:/data`, then run:

```sh
docker compose -f docker-compose.dev.yml up --build -d
docker compose -f docker-compose.dev.yml down
python3 scripts/seed-demo-data.py ./demo-data/downloads
docker compose -f docker-compose.dev.yml up --build -d
```

The seeder creates one fictional campaign, eight posts, and local SVG images. It refuses to add demo records if the target database already contains content, and it can be run again safely without duplicates.
