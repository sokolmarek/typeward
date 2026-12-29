// A sample to try things out. Delete the project when you no longer need it.
#set document(title: "How a Cup of Tea Cools")
#set page(paper: "a4", margin: 2.5cm)
#set text(size: 11pt)
#set par(justify: true)
#set heading(numbering: "1")
#set math.equation(numbering: "(1)")

#align(center)[
  #text(size: 1.6em)[How a Cup of Tea Cools]

  Your Name
]
#v(1em)

= The question

A cup of tea is poured at 90 °C and left in a room at 20 °C. How long does it take to cool to 60 °C, when it can be drunk?

= The model

Newton found that a warm body cools faster the warmer it is than the room around it @newton1701. If the tea starts at the temperature $T_0$ and the room has the temperature $T_r$, then the tea has, after $t$ minutes, the temperature

$ T(t) = T_r + (T_0 - T_r) e^(-k t), $ <cooling>

where the number $k$ says how fast the cup lets the heat out.

= The answer

For $k = 0.04$ per minute, @cooling gives the curve in @curve. The tea reaches 60 °C after 14 minutes.

#figure(
  image("cooling.svg", width: 60%),
  caption: [The temperature of the tea in the first hour.],
) <curve>

= Your turn

Change a sentence or a number in the source and press _Recompile_ above the preview. The figure is the file `cooling.svg`, and the citation comes from `references.bib`.

#bibliography("references.bib")
