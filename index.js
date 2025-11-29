require('dotenv').config()
const express = require('express')
const cors = require('cors');
const crypto = require('crypto');
const app = express()
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const stripe = require('stripe')(process.env.SCRIPT_SECRET_KEY);
const admin = require("firebase-admin");
const port = process.env.PORT || 3000

//! middleware 
app.use(express.json())
app.use(cors())

//! Firebase SDK 
const serviceAccount = require("./zapshift-firebase-adminsdk.json");
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});



//! firebase verifyToken middleware 
const verifyFirebaseToken = async (req, res, next) => {
    const token = req.headers.authorization;

    if (!token) {
        return res.status(401).json({ message: 'unauthorize access' });
    }

    try {
        const idToken = token.split(' ')[1];
        const decode = await admin.auth().verifyIdToken(idToken);
        req.decode_email = decode.email
        // console.log('Decode data', decode)
        next()
    }
    catch (err) {
        return res.status(401).json({ message: 'UnAuthorize Access' });
    }

}


//! Genarate Tracking ID 
function generateTrackingId() {
    const prefix = "TRK";
    const year = new Date().getFullYear().toString().slice(-2); // 25

    // 10 bytes → 20 chars hex → super short & strong
    const randomHex = crypto.randomBytes(10).toString('hex').toUpperCase();

    return `${prefix}-${year}${randomHex}`;
}

//! Database uri
const uri = process.env.DATABASE_URL

//! Database clinet 
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});


//! API Main Function 
async function run() {
    try {
        await client.connect();

        const db = client.db('zap_Shift_DB')
        const userCollection = db.collection('users');
        const percelsCollection = db.collection('percels');
        const paymentCollection = db.collection('payments');
        const riderCollection = db.collection('riders');

        //! Admin middleware authentication 
        const verifyByAdmin = async (req, res, next) => {
            const email = req.decode_email;
            const query = { email }
            const user = await userCollection.findOne(query);
            if (user.role !== 'admin') {
                return res.status(403).json({ message: 'forbidden access' })
            }
            next()
        }

        // ****** USER RELETED API ******

        //! Post user data in database releted api 
        app.post('/users', async (req, res) => {
            const user = req.body;
            user.role = 'user';
            user.createdAt = new Date();

            const email = user.email
            const userExists = await userCollection.findOne({ email })
            if (userExists) {
                return res.json({ message: 'User Already Exists' })
            }

            const result = await userCollection.insertOne(user)
            res.json(result)
        })

        //! get all user api 
        app.get('/users', verifyFirebaseToken, verifyByAdmin, async (req, res) => {

            const searchText = req.query.searchText;
            const query = {}
            if (searchText) {
                query.displayName = { $regex: searchText, $options: 'i' }
            }
            const result = await userCollection.find(query).limit(4).toArray();
            res.json(result)

        })

        //! make admin to user releted api 
        app.patch('/users/:id/role', async (req, res) => {

            const id = req.params.id;
            const roleInfo = req.body;
            const query = { _id: new ObjectId(id) };
            const update = {
                $set: {
                    role: roleInfo.role
                },
            }
            const result = await userCollection.updateOne(query, update)
            res.json(result)
        });

        app.get('/users/:email/role', async (req, res) => {
            const email = req.params.email;
            const query = { email };
            const result = await userCollection.findOne(query);
            res.json({ role: result?.role || 'user' })
        })


        // ****** PERCEL RELATED ALL API ****** 

        //! Percel data insert db api 
        app.post('/percels', async (req, res) => {
            const percel = req.body;
            percel.createdAt = new Date()
            const result = await percelsCollection.insertOne(percel)
            res.json(result)
        });

        //! Get percel data by specific email
        app.get('/percels', async (req, res) => {
            const email = req.query.email
            const query = {};
            if (query) {
                query.senderEmail = email
            }
            const result = await percelsCollection.find(query).toArray()
            res.send(result)
        })

        //! Percel Delete api 
        app.delete('/percel/:id', async (req, res) => {
            const id = req.params.id;
            const query = { _id: new ObjectId(id) }
            const result = await percelsCollection.deleteOne(query).toArray()
            res.json(result)
        })

        //! rider request percel 
        app.get('/percel-riders', async (req, res) => {
            const { riderEmail, delivaryStatus } = req.query;
            const query = {};

            if (riderEmail) {
                query.riderEmail = riderEmail
            }

            if (delivaryStatus) {
                query.delivaryStatus = { $nin: ['percel-Delivered'] }
            }

            const result = await percelsCollection.find(query).toArray()
            res.json(result);
        })

        //! find percel for pay and other 
        app.get('/percels/:id', async (req, res) => {
            const { id } = req.params
            const query = { _id: new ObjectId(id) }
            const result = await percelsCollection.findOne(query)
            res.json(result)
        });

        app.patch('/percel/:id', async (req, res) => {
            const { riderName, riderId, riderEmail } = req.body;
            const id = req.params.id;
            const query = { _id: new ObjectId(id) }

            const updateDoc = {
                $set: {
                    delivaryStatus: 'driver_Assigned',
                    riderId: riderId,
                    riderName: riderName,
                    riderEmail: riderEmail,
                }
            }

            const result = await percelsCollection.updateOne(query, updateDoc);

            const riderQuery = { _id: new ObjectId(riderId) }
            const riderUpdateDoc = {
                $set: {
                    workStatus: 'in_delivary',
                }
            }

            const riderResult = await riderCollection.updateOne(riderQuery, riderUpdateDoc);
            res.json(riderResult)
        })

        //! Handle Percel request accept or reject
        app.patch('/percels-request/:id', async (req, res) => {

            const { delivaryStatus, riderEmail } = req.body;
            const { id } = req.params;

            const query = { _id: new ObjectId(id) };

            const updateDoc = {
                $set: {
                    delivaryStatus: delivaryStatus
                }
            }

            const result = await percelsCollection.updateOne(query, updateDoc);
            if (delivaryStatus === 'percel-Delivered') {
                const riderQuery = {email : riderEmail };
                const workupdateDoc = {
                    $set: {
                        workStatus: 'available'
                    }
                }

                const riderResult = await riderCollection.updateOne(riderQuery, workupdateDoc)
            }

            res.json(result);
        })

        // ******* PAYMENT RELETED API HERE *******

        //! payment success another page releted api
        /*   app.post('/create-checkout-session', async (req, res) => {
              const paymentInfo = req.body;
              const amount = parseInt(paymentInfo.cost)
  
              const session = await stripe.checkout.sessions.create({
                  line_items: [
                      {
                          price_data: {
                              currency: 'USD',
                              unit_amount: amount,
                              product_data: {
                                  name: paymentInfo.percelName
                              }
                          },
                          quantity: 1,
                      },
                  ],
                  customer_email: paymentInfo.senderEmail,
                  mode: 'payment',
                  metadata: {
                      percelId: paymentInfo.percelId
                  },
                  success_url: `${process.env.SCRIPT_SITE_DOMAIN}/dashboard/payment-success`,
                  cancel_url: `${process.env.SCRIPT_SITE_DOMAIN}/dashboard/payment-cancel`,
              });
  
              res.send({ url: session.url })
          }) */

        //!  payment page releted api 
        /*   app.post('/create-checkout-session', async (req, res) => {
  
              const paymentInfo = req.body;
              const amount = parseFloat(paymentInfo.cost) * 100
  
              const session = await stripe.checkout.sessions.create({
                  line_items: [
                      {
                          price_data: {
                              unit_amount: amount,
                              currency: 'USD',
                              product_data: {
                                  name: paymentInfo.percelName,
                              }
                          },
                          quantity: 1,
                      },
                  ],
                  mode: 'payment',
                  metadata: {
                      percelName: paymentInfo.percelName,
                      percelId: paymentInfo.percelId,
                  },
                  customer_email: paymentInfo.senderEmail,
                  success_url: `${process.env.SCRIPT_SITE_DOMAIN}/dashboard/success-payment`,
                  cancel_url: `${process.env.SCRIPT_SITE_DOMAIN}/dashboard/payment-cancel`,
              })
  
              res.json({ url: session.url })
          }); */

        app.post('/create-checkout-session', async (req, res) => {
            const paymentInfo = req.body;
            const amount = paymentInfo.cost * 100
            const session = await stripe.checkout.sessions.create({
                line_items: [
                    {
                        price_data: {
                            currency: 'USD',
                            unit_amount: amount,
                            product_data: {
                                name: paymentInfo.percelName
                            }
                        },
                        quantity: 1,
                    },
                ],
                mode: 'payment',
                metadata: {
                    percelId: paymentInfo.percelId,
                    percelName: paymentInfo.percelName,
                },
                customer_email: paymentInfo.senderEmail,
                success_url: `${process.env.SCRIPT_SITE_DOMAIN}/dashboard/success-payment?session_id={CHECKOUT_SESSION_ID}`,
                cancel_url: `${process.env.SCRIPT_SITE_DOMAIN}/dashboard/payment-cancel`
            })

            res.json({ url: session.url })
        })



        //! payment success verify and update 

        app.patch('/success-payment', async (req, res) => {
            const sessionId = req.query.session_id;
            const session = await stripe.checkout.sessions.retrieve(sessionId)
            const trackingId = generateTrackingId()
            // console.log(session)

            // checking duplicate 
            const transactionId = session.payment_intent;
            const query = { transactionId: transactionId }
            const paymentExisting = await paymentCollection.findOne(query)
            if (paymentExisting) {
                return res.json({ message: 'Data Already Exits', transactionId: transactionId, trackingId: trackingId })
            }

            if (session.payment_status === 'paid') {
                id = session.metadata.percelId
                const query = { _id: new ObjectId(id) }
                const update = {
                    $set: {
                        paymentStatus: 'paid',
                        trackingId: trackingId,
                        delivaryStatus: 'pending-pickup'
                    }
                }

                const result = await percelsCollection.updateOne(query, update)
                res.json(result)
            }

            const payment = {
                percelName: session.metadata.percelName,
                percelId: session.metadata.percelId,
                amount: session.amount_total,
                customerEmail: session.customer_email,
                paymentStatus: session.payment_status,
                paidAt: new Date(),
                transactionId: session.payment_intent,
                trackingId: trackingId
            }

            if (session.payment_status === 'paid') {
                const resultPayment = await paymentCollection.insertOne(payment)
                res.json({ status: true, trackingId: trackingId, transactionId: transactionId, resultPayment })
            }


        })



        //! Get payment history Related api : 
        app.get('/payment-history', verifyFirebaseToken, async (req, res) => {

            const email = req.query.email;
            const query = {};
            if (email) {
                query.customerEmail = email

                // checking valid or not valid user token email
                if (email !== req.decode_email) {
                    return res.status(403).json({ message: 'forbidden access' })
                }
            }


            const result = await paymentCollection.find(query).sort({ paidAt: -1 }).toArray();
            res.json(result);
        })

        // ********* RIDERS RELETED API HERE  **********
        //! post rider data in database 
        app.post('/riders', async (req, res) => {
            const riders = req.body;
            riders.rule = 'user'
            riders.status = 'pending',
                riders.createdAt = new Date()

            const result = await riderCollection.insertOne(riders)
            res.json(result)
        })

        //! get riders data api here 
        app.get('/riders', async (req, res) => {
            const query = {}
            if (req.query.status) {
                query.status = req.query.status
            }
            const result = await riderCollection.find(query).toArray()
            res.json(result)
        })

        // ! Rider managed releted apis 
        app.patch('/riders/:id', verifyFirebaseToken, async (req, res) => {
            try {
                const { status, email } = req.body;
                const { id } = req.params;

                // Update rider status
                const riderQuery = { _id: new ObjectId(id) };
                const riderUpdate = { $set: { status, workStatus: 'available' } };
                const riderResult = await riderCollection.updateOne(riderQuery, riderUpdate);

                let roleResult = null;
                let userResult = null;

                if (status === 'approved' && email) {
                    //Update rider rule
                    roleResult = await riderCollection.updateOne(
                        { email },
                        { $set: { rule: 'rider' } }
                    );

                    //  Update user role
                    userResult = await userCollection.updateOne(
                        { email },
                        { $set: { role: 'rider' } }
                    );
                }


                res.json({ riderResult, roleResult, userResult });
            } catch (err) {
                console.error(err);
                res.status(500).json({ error: 'Something went wrong' });
            }
        });


        /*      app.patch('/riders/:id', verifyFirebaseToken, async (req, res) => {
                 const status = req.body.status;
                 const { id } = req.params;
                 const query = { _id: new ObjectId(id) }
                 const updateDoc = {
                     $set: {
                         status: status,
                         workStatus: 'available'
                     }
                 }
     
                 const result = await riderCollection.updateOne(query, updateDoc)
                 res.json(result)
     
                 if (status === 'approved') {
                     const email = req.body.email;
                     const query = { email: email }
                     const updateRule = {
                         $set: {
                             rule: 'rider'
                         }
                     }
     
                     const roleResult = await riderCollection.updateOne(query, updateRule)
                     res.json(roleResult)
                 }
     
                 if(status === 'approved'){
                     
                     const email = req.body.email;
                     const query = {email:email};
                     const updateDoc = {
                         $set: {
                             role : 'rider'
                         }
                     }
                     const userResult = await userCollection.updateOne(query,updateDoc)
                     res.json(userResult)
                 }
                  
             }) */

        //! Rider request delete api here 
        app.delete('/riders/:id', async (req, res) => {
            const id = req.params.id;
            const query = { _id: new ObjectId(id) }
            const result = await riderCollection.deleteOne(query)
            res.json(result);
        })

        //! get pending riders api 
        app.get('/percel-status', async (req, res) => {

            const delivaryStatus = req.query.delivaryStatus;
            const query = { delivaryStatus: delivaryStatus }
            const result = await percelsCollection.find(query).toArray()
            res.send(result)

        })

        //! Assign rider for percel -> api here 
        app.get('/riders-assign', async (req, res) => {

            const { status, district, workStatus } = req.query;

            const query = {}
            if (status) {
                query.status = status
            }

            if (district) {
                query.district = district;
            }

            if (workStatus) {
                query.workStatus = workStatus
            }

            const result = await riderCollection.find(query).toArray()
            res.json(result)

        })



        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {

    }
}
run().catch(console.dir);



app.get('/', (req, res) => {
    res.send('Zap is shifting shifting')
})

app.listen(port, () => {
    console.log(`Example app listening on port ${port}`)
})
