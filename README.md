# Imagera for Directus

A step for Directus Flows that makes pictures, videos, voices, music and 3D models with AI, and keeps them in your files.

![The step in the flow editor: a model is chosen, below it stand its settings](https://raw.githubusercontent.com/alexadams6ix/directus-extension-imagera/main/pictures/form.jpg)

- About 400 models in one list. The form shows the settings of the model you choose, and from which price it runs.
- Every setting can take values from the flow, for example `A photo of {{ $trigger.payload.name }}`.
- Finished files land in a folder of your project. The step returns their ids.
- You can say how much a run may cost. The step then asks for the price first and stops if it is higher.

## Install

Open **Settings → Marketplace** in Directus, search for "imagera" and install it. It works with Directus 10.13, 11 and 12.

The step runs in the sandbox of Directus. It can reach two things only: `api.imagera.ai`, and the address that adds a file to a project.

## Your first picture

1. Make an API key at [platform.imagera.ai/keys](https://platform.imagera.ai/keys). A key of the type "Test" costs nothing and returns a sample file.
2. Make a flow, add the step **Imagera**, choose a model, write a prompt and paste the key.
3. Run the flow. The log shows the link to your picture.

## A button that fills in the picture of an item

This flow puts a button on the page of a product. It reads the name, makes a picture and saves it with the product.

| Step | Settings |
|---|---|
| Trigger **Manual** | Collection `products`, location "Item page" |
| **Read Data**, key `product` | Collection `products`, IDs `{{ $trigger.body.keys[0] }}` |
| **Imagera**, key `picture` | Prompt `A product photo of {{ product.name }} on a light table`, Files on |
| **Update Data** | Collection `products`, IDs `{{ $trigger.body.keys[0] }}`, payload `{ "image": "{{ picture.file }}" }` |

Leave "Asynchronous" on in the trigger. A picture takes seconds, a video can take minutes.

## Keep the files

Switch **Files** on, and the step asks for two things: the address of your project, which is filled in already and has to start with https, and an access token. Make a user for this whose role or policy may create and read files, and give that user a static token. A file gets the prompt as its title, or the title you type, and the tag `ai-generated`.

With **Files** off you get links. They stop working after a year at the latest, so save what you want to keep.

## Keep the key out of the step

On your own server you can set two environment variables:

```
IMAGERA_API_KEY=ima_sk_live_…
FLOWS_ENV_ALLOW_LIST=IMAGERA_API_KEY
```

Then type `{{ $env.IMAGERA_API_KEY }}` as the API key. Directus also hides the key in the log of the flow this way.

## What the step returns

```json
{
  "request_id": "the number of the run",
  "model": "seedream-5-5",
  "cost": 0.056,
  "url": "link to the first file",
  "urls": ["links to all files"],
  "file": "id of the first file in Directus",
  "files": ["ids of all files in Directus"]
}
```

`cost` is in US dollars. If something goes wrong, the flow takes the path for failures, and the message says why.

## Pictures you send along

Some models start from a picture or a film. They need an address that everybody can open. Files in Directus are private at first: `https://your-project/assets/<id>` works once you allow public access to that file.

## Good to know

- A run that fails costs nothing. If a connection breaks, the step asks again under the same number, so a run is never paid twice.
- The content filter of the models stays on.
- To choose the model in the flow, type a value such as `{{ $trigger.body.model }}` into the model field. Its settings then go into one field as JSON.

Every change is tested inside Directus 10.13, 11.17 and 12.8, against a stand-in for the API.

---

Made by the team of [Imagera](https://imagera.ai/), an AI studio for pictures, video, voice and music in the browser. The API has its own site: [platform.imagera.ai](https://platform.imagera.ai/). Questions and ideas are welcome as an [issue](https://github.com/alexadams6ix/directus-extension-imagera/issues). The code was written with AI assistance (Claude Code). MIT licence.
