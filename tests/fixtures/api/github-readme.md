# quillcut

A [Quillpad](https://quillpad.example/) plugin which cuts long notes into chunks that end on sentence boundaries.

## Installation

npm:

```
npm install quillcut
```

Browser:

```html
<script src="https://cdn.quillpad.example/quillpad.js"></script>
<script src="https://cdn.quillpad.example/quillcut.js"></script>
```

## Usage

```js
// For Node.js
var Quillpad = require('quillpad')
var quillcut = require('quillcut')

var cut = quillcut.cut
var quillpad = new Quillpad()
quillpad.use(cut)
var chunks = quillpad.chunks('One. Two. Three.')
```

quillcut is a suite of plugins which can be applied individually. The available plugins are as follows:

- `sentences` (for cutting at `.`, `!` and `?`)
- `paragraphs`
- `lines`
- `cut` (which applies all of the above)

So for example, if you only wish to cut paragraphs:

```js
var paragraphs = require('quillcut').paragraphs
var quillpad = new Quillpad()
quillpad.use(paragraphs)
```

## License

quillcut is copyright © 2026 Ferndale Labs and released under the MIT license.
